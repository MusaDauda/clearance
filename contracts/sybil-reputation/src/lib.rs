#![cfg_attr(target_arch = "wasm32", no_std)]

use concordium_std::*;

pub const NULLIFIER_ATTESTATION_DOMAIN: &[u8; 28] = b"CLEARANCE_NULLIFIER_ATTEST1:";

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum EscrowOutcomeMirror {
    Released,
    SlashedTimeout,
}

/// Wire-compatible with `clearance_escrow::EscrowReceipt`.
#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct EscrowReceiptMirror {
    pub receipt_id: u64,
    pub order_id: u64,
    pub buyer_principal: AccountAddress,
    pub seller_account: AccountAddress,
    pub seller_badge_id: String,
    pub amount_minor: u64,
    pub payload_sha256: [u8; 32],
    pub settled_at: Timestamp,
    pub outcome: EscrowOutcomeMirror,
}

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub struct OrderIdQuery {
    pub order_id: u64,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct NullifierAttestationMessage {
    pub domain_prefix: [u8; 28],
    pub buyer_principal: AccountAddress,
    pub seller_badge_id: String,
    pub order_id: u64,
    pub identity_nullifier: [u8; 32],
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq, Default)]
pub struct SellerReputationSummary {
    pub seller_badge_id: String,
    pub unique_verified_principals: u64,
    pub total_settled_volume_minor: u64,
    pub cumulative_rating_bps: u64,
    pub average_rating_bps: u64,
    pub released_count: u64,
    pub slashed_timeout_count: u64,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct VerifiedFeedbackRecord {
    pub order_id: u64,
    pub buyer_principal: AccountAddress,
    pub seller_badge_id: String,
    pub identity_nullifier: [u8; 32],
    pub rating_bps: u16,
    pub feedback_comment_hash: [u8; 32],
    pub payload_sha256: [u8; 32],
    pub outcome: EscrowOutcomeMirror,
    pub recorded_at: Timestamp,
}

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub struct InitReputationParams {
    pub escrow_contract_address: ContractAddress,
    pub nullifier_verifier_pubkey: PublicKeyEd25519,
}

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub struct SubmitFeedbackParams {
    pub order_id: u64,
    pub identity_nullifier: [u8; 32],
    pub verifier_signature: SignatureEd25519,
    pub rating_bps: u16,
    pub feedback_comment_hash: [u8; 32],
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct SellerBadgeQuery {
    pub seller_badge_id: String,
}

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct ReputationState<S = StateApi> {
    pub escrow_contract_address: ContractAddress,
    pub nullifier_verifier_pubkey: PublicKeyEd25519,
    pub reviewed_orders: StateSet<u64, S>,
    pub reviewed_by_account: StateSet<(String, AccountAddress), S>,
    pub reviewed_by_nullifier: StateSet<(String, [u8; 32]), S>,
    pub seller_summaries: StateMap<String, SellerReputationSummary, S>,
    pub feedback_records: StateMap<u64, VerifiedFeedbackRecord, S>,
}

#[derive(Debug, PartialEq, Eq, Reject, Serialize, SchemaType)]
pub enum ReputationError {
    #[from(ParseError)]
    ParseParams,
    ContractSenderNotAllowed,
    InvalidRatingBps,
    EscrowReceiptNotFound,
    CallerNotBuyerPrincipal,
    OrderAlreadyReviewed,
    DuplicateAccountReview,
    DuplicateIdentityNullifier,
    InvalidNullifierSignature,
    SellerNotFound,
}

#[init(contract = "clearance_reputation", parameter = "InitReputationParams")]
pub fn init(
    ctx: &InitContext,
    state_builder: &mut StateBuilder,
) -> Result<ReputationState, ReputationError> {
    let params: InitReputationParams = ctx.parameter_cursor().get()?;
    Ok(ReputationState {
        escrow_contract_address: params.escrow_contract_address,
        nullifier_verifier_pubkey: params.nullifier_verifier_pubkey,
        reviewed_orders: state_builder.new_set(),
        reviewed_by_account: state_builder.new_set(),
        reviewed_by_nullifier: state_builder.new_set(),
        seller_summaries: state_builder.new_map(),
        feedback_records: state_builder.new_map(),
    })
}

fn fetch_escrow_receipt(
    host: &Host<ReputationState>,
    order_id: u64,
) -> Result<EscrowReceiptMirror, ReputationError> {
    let escrow = host.state().escrow_contract_address;
    let mut resp = host
        .invoke_contract_read_only(
            &escrow,
            &OrderIdQuery { order_id },
            EntrypointName::new_unchecked("get_escrow_receipt"),
            Amount::zero(),
        )
        .map_err(|_| ReputationError::EscrowReceiptNotFound)?
        .ok_or(ReputationError::EscrowReceiptNotFound)?;
    resp.get().map_err(|_| ReputationError::EscrowReceiptNotFound)
}

/// Requires a settled escrow receipt, unique owner account per seller, and unique signed identity nullifier.
#[receive(
    contract = "clearance_reputation",
    name = "submit_verified_feedback",
    parameter = "SubmitFeedbackParams",
    return_value = "SellerReputationSummary",
    error = "ReputationError",
    crypto_primitives,
    mutable
)]
pub fn submit_verified_feedback(
    ctx: &ReceiveContext,
    host: &mut Host<ReputationState>,
    crypto_primitives: &CryptoPrimitives,
) -> Result<SellerReputationSummary, ReputationError> {
    let caller = match ctx.sender() {
        Address::Account(acc) => acc,
        Address::Contract(_) => return Err(ReputationError::ContractSenderNotAllowed),
    };

    let params: SubmitFeedbackParams = ctx.parameter_cursor().get()?;
    ensure!(params.rating_bps <= 10_000, ReputationError::InvalidRatingBps);
    ensure!(
        !host.state().reviewed_orders.contains(&params.order_id),
        ReputationError::OrderAlreadyReviewed
    );

    let receipt = fetch_escrow_receipt(host, params.order_id)?;
    ensure!(
        caller == receipt.buyer_principal,
        ReputationError::CallerNotBuyerPrincipal
    );

    let account_key = (receipt.seller_badge_id.clone(), receipt.buyer_principal);
    ensure!(
        !host.state().reviewed_by_account.contains(&account_key),
        ReputationError::DuplicateAccountReview
    );

    let nullifier_key = (receipt.seller_badge_id.clone(), params.identity_nullifier);
    ensure!(
        !host.state().reviewed_by_nullifier.contains(&nullifier_key),
        ReputationError::DuplicateIdentityNullifier
    );

    let attestation = NullifierAttestationMessage {
        domain_prefix: *NULLIFIER_ATTESTATION_DOMAIN,
        buyer_principal: receipt.buyer_principal,
        seller_badge_id: receipt.seller_badge_id.clone(),
        order_id: params.order_id,
        identity_nullifier: params.identity_nullifier,
    };
    let message = to_bytes(&attestation);
    let verifier_key = host.state().nullifier_verifier_pubkey;
    ensure!(
        crypto_primitives.verify_ed25519_signature(
            verifier_key,
            params.verifier_signature,
            &message
        ),
        ReputationError::InvalidNullifierSignature
    );

    let state = host.state_mut();
    let _ = state.reviewed_orders.insert(params.order_id);
    let _ = state.reviewed_by_account.insert(account_key);
    let _ = state.reviewed_by_nullifier.insert(nullifier_key);

    let mut summary = state
        .seller_summaries
        .get(&receipt.seller_badge_id)
        .map(|s| s.clone())
        .unwrap_or_else(|| SellerReputationSummary {
            seller_badge_id: receipt.seller_badge_id.clone(),
            ..Default::default()
        });

    summary.unique_verified_principals = summary.unique_verified_principals.saturating_add(1);
    summary.total_settled_volume_minor = summary
        .total_settled_volume_minor
        .saturating_add(receipt.amount_minor);
    summary.cumulative_rating_bps = summary
        .cumulative_rating_bps
        .saturating_add(u64::from(params.rating_bps));
    summary.average_rating_bps =
        summary.cumulative_rating_bps / summary.unique_verified_principals;

    match receipt.outcome {
        EscrowOutcomeMirror::Released => {
            summary.released_count = summary.released_count.saturating_add(1);
        }
        EscrowOutcomeMirror::SlashedTimeout => {
            summary.slashed_timeout_count = summary.slashed_timeout_count.saturating_add(1);
        }
    }

    let _ = state
        .seller_summaries
        .insert(receipt.seller_badge_id.clone(), summary.clone());

    let _ = state.feedback_records.insert(
        params.order_id,
        VerifiedFeedbackRecord {
            order_id: params.order_id,
            buyer_principal: receipt.buyer_principal,
            seller_badge_id: receipt.seller_badge_id,
            identity_nullifier: params.identity_nullifier,
            rating_bps: params.rating_bps,
            feedback_comment_hash: params.feedback_comment_hash,
            payload_sha256: receipt.payload_sha256,
            outcome: receipt.outcome,
            recorded_at: ctx.metadata().slot_time(),
        },
    );

    Ok(summary)
}

#[receive(
    contract = "clearance_reputation",
    name = "get_seller_reputation",
    parameter = "SellerBadgeQuery",
    return_value = "SellerReputationSummary",
    error = "ReputationError"
)]
pub fn get_seller_reputation(
    ctx: &ReceiveContext,
    host: &Host<ReputationState>,
) -> Result<SellerReputationSummary, ReputationError> {
    let query: SellerBadgeQuery = ctx.parameter_cursor().get()?;
    host.state()
        .seller_summaries
        .get(&query.seller_badge_id)
        .map(|s| s.clone())
        .ok_or(ReputationError::SellerNotFound)
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::collections::BTreeSet;

    #[test]
    fn matches_canonical_nullifier_attestation_layout() {
        let msg = NullifierAttestationMessage {
            domain_prefix: *NULLIFIER_ATTESTATION_DOMAIN,
            buyer_principal: AccountAddress([0x2A; 32]),
            seller_badge_id: "12802:0:104".to_string(),
            order_id: 77,
            identity_nullifier: [0xEE; 32],
        };
        let raw = to_bytes(&msg);
        assert_eq!(&raw[0..28], NULLIFIER_ATTESTATION_DOMAIN);
        assert_eq!(&raw[28..60], &[0x2A; 32]);
        let badge_len = u32::from_le_bytes(raw[60..64].try_into().unwrap()) as usize;
        assert_eq!(badge_len, 11);
        assert_eq!(&raw[64..75], b"12802:0:104");
        assert_eq!(u64::from_le_bytes(raw[75..83].try_into().unwrap()), 77);
        assert_eq!(&raw[83..115], &[0xEE; 32]);
    }

    #[test]
    fn enforces_two_tier_deduplication_sets() {
        let badge = "12802:0:104".to_string();
        let owner = AccountAddress([1u8; 32]);
        let mut by_account: BTreeSet<(String, AccountAddress)> = BTreeSet::new();
        let mut accepted = 0u32;
        for _ in 0..2000u32 {
            if by_account.insert((badge.clone(), owner)) {
                accepted += 1;
            }
        }
        assert_eq!(accepted, 1);

        let shared_nullifier = [0xCC; 32];
        let mut by_nullifier: BTreeSet<(String, [u8; 32])> = BTreeSet::new();
        let mut unique_humans = 0u32;
        for _ in 0..26u32 {
            if by_nullifier.insert((badge.clone(), shared_nullifier)) {
                unique_humans += 1;
            }
        }
        assert_eq!(unique_humans, 1);
    }
}
