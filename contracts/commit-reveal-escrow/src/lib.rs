#![cfg_attr(target_arch = "wasm32", no_std)]

use concordium_cis2::*;
use concordium_std::*;

pub const MAX_TX_EXPIRY_WINDOW_MS: u64 = 35_000;
pub const MIN_SLA_DURATION_SECS: u64 = 10;
pub const MAX_SLA_DURATION_SECS: u64 = 86_400;
pub const MIN_PAYLOAD_BYTES: usize = 16;

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaymentRail {
    Cis2Teurq,
    NativeCcd,
}

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum EscrowStatus {
    Locked,
    Released,
    Refunded,
}

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum EscrowOutcome {
    Released,
    SlashedTimeout,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct EscrowRecord {
    pub order_id: u64,
    pub buyer_principal: AccountAddress,
    pub sub_agent_key: Vec<u8>,
    pub seller_account: AccountAddress,
    pub seller_badge_id: String,
    pub domain_hash: [u8; 32],
    pub amount_minor: u64,
    pub payment_rail: PaymentRail,
    pub expected_schema_hash: [u8; 32],
    pub required_field_marker: Vec<u8>,
    pub committed_payload_sha256: Option<[u8; 32]>,
    pub locked_at: Timestamp,
    pub deadline: Timestamp,
    pub status: EscrowStatus,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct EscrowReceipt {
    pub receipt_id: u64,
    pub order_id: u64,
    pub buyer_principal: AccountAddress,
    pub seller_account: AccountAddress,
    pub seller_badge_id: String,
    pub amount_minor: u64,
    pub payload_sha256: [u8; 32],
    pub settled_at: Timestamp,
    pub outcome: EscrowOutcome,
}

/// Wire-compatible with `clearance_swarm_registry::ConsumeClearanceParams`.
#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct SwarmConsumeClearanceRequest {
    pub principal: AccountAddress,
    pub sub_agent_key: Vec<u8>,
    pub order_id: u64,
    pub seller_account: AccountAddress,
    pub seller_badge_hash: [u8; 32],
    pub domain_hash: [u8; 32],
    pub amount_minor: u64,
    pub category_bit: u32,
    pub tx_expiry_timestamp: Timestamp,
}

/// Wire-compatible with `clearance_swarm_registry::ClearanceVerificationResult`.
#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct SwarmClearanceResponse {
    pub cleared: bool,
    pub used_high_value_approval: bool,
    pub remaining_daily_cap_minor: u64,
    pub swarm_epoch: u64,
    pub cis8004_badge_id: String,
    pub lei_credential_hash: [u8; 32],
}

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub struct InitEscrowParams {
    pub swarm_registry_address: ContractAddress,
    pub teurq_token_address: ContractAddress,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct LockEscrowParams {
    pub order_id: u64,
    pub sub_agent_key: Vec<u8>,
    pub seller_account: AccountAddress,
    pub seller_badge_id: String,
    pub domain_hash: [u8; 32],
    pub amount_minor: u64,
    pub category_bit: u32,
    pub expected_schema_hash: [u8; 32],
    pub required_field_marker: Vec<u8>,
    pub sla_duration_secs: u64,
    pub tx_expiry_timestamp: Timestamp,
}

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub struct CommitDeliveryParams {
    pub order_id: u64,
    pub committed_payload_sha256: [u8; 32],
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct RevealDeliveryParams {
    pub order_id: u64,
    pub payload_preimage_bytes: Vec<u8>,
    pub schema_hash: [u8; 32],
    pub committed_payload_sha256: Option<[u8; 32]>,
}

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub struct OrderIdParam {
    pub order_id: u64,
}

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct EscrowState<S = StateApi> {
    pub swarm_registry_address: ContractAddress,
    pub teurq_token_address: ContractAddress,
    pub next_receipt_id: u64,
    pub escrows: StateMap<u64, EscrowRecord, S>,
    pub receipts: StateMap<u64, EscrowReceipt, S>,
}

#[derive(Debug, PartialEq, Eq, Reject, Serialize, SchemaType)]
pub enum EscrowError {
    #[from(ParseError)]
    ParseParams,
    ContractSenderNotAllowed,
    TransactionExpired,
    ExpiryWindowTooLong,
    OrderAlreadyExists,
    InvalidEscrowAmount,
    InvalidSlaDuration,
    NativeCcdAmountMismatch,
    SubAgentRevokedOrUnauthorized,
    Cis2TransferFailed,
    NativeTransferFailed,
    OrderNotFound,
    EscrowNotLocked,
    UnauthorizedSeller,
    SlaDeadlineExpired,
    SlaDeadlineNotYetExpired,
    PayloadTooShort,
    MissingRequiredFieldMarker,
    SchemaHashMismatch,
    PreimageHashMismatch,
    ReceiptNotFound,
    TimestampOverflow,
    DeliveryCommitmentMissing,
}

fn contains_subslice(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() {
        return true;
    }
    haystack.windows(needle.len()).any(|w| w == needle)
}

#[init(contract = "clearance_escrow", parameter = "InitEscrowParams")]
pub fn init(
    ctx: &InitContext,
    state_builder: &mut StateBuilder,
) -> Result<EscrowState, EscrowError> {
    let params: InitEscrowParams = ctx.parameter_cursor().get()?;
    Ok(EscrowState {
        swarm_registry_address: params.swarm_registry_address,
        teurq_token_address: params.teurq_token_address,
        next_receipt_id: 1,
        escrows: state_builder.new_map(),
        receipts: state_builder.new_map(),
    })
}

fn transfer_teurq_out(
    host: &mut Host<EscrowState>,
    self_address: ContractAddress,
    to: AccountAddress,
    amount_minor: u64,
) -> Result<(), EscrowError> {
    let token_contract = host.state().teurq_token_address;
    let payload = TransferParams(vec![Transfer {
        token_id: TokenIdUnit(),
        amount: TokenAmountU64(amount_minor),
        from: Address::Contract(self_address),
        to: Receiver::from_account(to),
        data: AdditionalData::empty(),
    }]);

    host.invoke_contract(
        &token_contract,
        &payload,
        EntrypointName::new_unchecked("transfer"),
        Amount::zero(),
    )
    .map_err(|_| EscrowError::Cis2TransferFailed)?;
    Ok(())
}

fn pull_teurq_in(
    host: &mut Host<EscrowState>,
    self_address: ContractAddress,
    buyer: AccountAddress,
    amount_minor: u64,
) -> Result<(), EscrowError> {
    let token_contract = host.state().teurq_token_address;
    let payload = TransferParams(vec![Transfer {
        token_id: TokenIdUnit(),
        amount: TokenAmountU64(amount_minor),
        from: Address::Account(buyer),
        to: Receiver::from_contract(
            self_address,
            OwnedEntrypointName::new_unchecked(String::new()),
        ),
        data: AdditionalData::empty(),
    }]);

    host.invoke_contract(
        &token_contract,
        &payload,
        EntrypointName::new_unchecked("transfer"),
        Amount::zero(),
    )
    .map_err(|_| EscrowError::Cis2TransferFailed)?;
    Ok(())
}

#[receive(
    contract = "clearance_escrow",
    name = "lock_escrow",
    parameter = "LockEscrowParams",
    error = "EscrowError",
    crypto_primitives,
    payable,
    mutable
)]
pub fn lock_escrow(
    ctx: &ReceiveContext,
    host: &mut Host<EscrowState>,
    amount: Amount,
    crypto_primitives: &CryptoPrimitives,
) -> Result<(), EscrowError> {
    let buyer_principal = match ctx.sender() {
        Address::Account(acc) => acc,
        Address::Contract(_) => return Err(EscrowError::ContractSenderNotAllowed),
    };

    let params: LockEscrowParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();

    ensure!(now <= params.tx_expiry_timestamp, EscrowError::TransactionExpired);
    let max_expiry = now
        .checked_add(Duration::from_millis(MAX_TX_EXPIRY_WINDOW_MS))
        .ok_or(EscrowError::TimestampOverflow)?;
    ensure!(
        params.tx_expiry_timestamp <= max_expiry,
        EscrowError::ExpiryWindowTooLong
    );

    ensure!(params.amount_minor > 0, EscrowError::InvalidEscrowAmount);
    ensure!(
        (MIN_SLA_DURATION_SECS..=MAX_SLA_DURATION_SECS).contains(&params.sla_duration_secs),
        EscrowError::InvalidSlaDuration
    );
    ensure!(
        host.state().escrows.get(&params.order_id).is_none(),
        EscrowError::OrderAlreadyExists
    );

    // Check live swarm delegation and kill-switch state before moving funds.
    let swarm_addr = host.state().swarm_registry_address;
    let check_req = SwarmConsumeClearanceRequest {
        principal: buyer_principal,
        sub_agent_key: params.sub_agent_key.clone(),
        order_id: params.order_id,
        seller_account: params.seller_account,
        seller_badge_hash: crypto_primitives.hash_sha2_256(params.seller_badge_id.as_bytes()).0,
        domain_hash: params.domain_hash,
        amount_minor: params.amount_minor,
        category_bit: params.category_bit,
        tx_expiry_timestamp: params.tx_expiry_timestamp,
    };
    let (_, response) = host
        .invoke_contract(
            &swarm_addr,
            &check_req,
            EntrypointName::new_unchecked("consume_execution_clearance"),
            Amount::zero(),
        )
        .map_err(|_| EscrowError::SubAgentRevokedOrUnauthorized)?;
    let mut resp = response.ok_or(EscrowError::SubAgentRevokedOrUnauthorized)?;
    let clearance: SwarmClearanceResponse = resp
        .get()
        .map_err(|_| EscrowError::SubAgentRevokedOrUnauthorized)?;
    ensure!(clearance.cleared, EscrowError::SubAgentRevokedOrUnauthorized);

    let payment_rail = if amount.micro_ccd() > 0 {
        ensure!(
            amount.micro_ccd() == params.amount_minor,
            EscrowError::NativeCcdAmountMismatch
        );
        PaymentRail::NativeCcd
    } else {
        pull_teurq_in(host, ctx.self_address(), buyer_principal, params.amount_minor)?;
        PaymentRail::Cis2Teurq
    };

    let deadline = now
        .checked_add(Duration::from_seconds(params.sla_duration_secs))
        .ok_or(EscrowError::TimestampOverflow)?;

    let record = EscrowRecord {
        order_id: params.order_id,
        buyer_principal,
        sub_agent_key: params.sub_agent_key,
        seller_account: params.seller_account,
        seller_badge_id: params.seller_badge_id,
        domain_hash: params.domain_hash,
        amount_minor: params.amount_minor,
        payment_rail,
        expected_schema_hash: params.expected_schema_hash,
        required_field_marker: params.required_field_marker,
        committed_payload_sha256: None,
        locked_at: now,
        deadline,
        status: EscrowStatus::Locked,
    };

    let _ = host.state_mut().escrows.insert(params.order_id, record);
    Ok(())
}

#[receive(
    contract = "clearance_escrow",
    name = "commit_delivery",
    parameter = "CommitDeliveryParams",
    error = "EscrowError",
    mutable
)]
pub fn commit_delivery(
    ctx: &ReceiveContext,
    host: &mut Host<EscrowState>,
) -> Result<(), EscrowError> {
    let params: CommitDeliveryParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let mut record = host
        .state_mut()
        .escrows
        .get_mut(&params.order_id)
        .ok_or(EscrowError::OrderNotFound)?;

    ensure!(
        ctx.sender() == Address::Account(record.seller_account),
        EscrowError::UnauthorizedSeller
    );
    ensure!(record.status == EscrowStatus::Locked, EscrowError::EscrowNotLocked);
    ensure!(now <= record.deadline, EscrowError::SlaDeadlineExpired);

    record.committed_payload_sha256 = Some(params.committed_payload_sha256);
    Ok(())
}

#[receive(
    contract = "clearance_escrow",
    name = "reveal_delivery",
    parameter = "RevealDeliveryParams",
    return_value = "EscrowReceipt",
    error = "EscrowError",
    crypto_primitives,
    mutable
)]
pub fn reveal_delivery(
    ctx: &ReceiveContext,
    host: &mut Host<EscrowState>,
    crypto_primitives: &CryptoPrimitives,
) -> Result<EscrowReceipt, EscrowError> {
    let params: RevealDeliveryParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();

    let (
        buyer_principal,
        seller_account,
        seller_badge_id,
        amount_minor,
        payment_rail,
        expected_schema_hash,
        required_field_marker,
        committed_hash,
        deadline,
        status,
    ) = {
        let r = host
            .state()
            .escrows
            .get(&params.order_id)
            .ok_or(EscrowError::OrderNotFound)?;
        (
            r.buyer_principal,
            r.seller_account,
            r.seller_badge_id.clone(),
            r.amount_minor,
            r.payment_rail,
            r.expected_schema_hash,
            r.required_field_marker.clone(),
            r.committed_payload_sha256,
            r.deadline,
            r.status,
        )
    };

    ensure!(
        ctx.sender() == Address::Account(seller_account),
        EscrowError::UnauthorizedSeller
    );
    ensure!(status == EscrowStatus::Locked, EscrowError::EscrowNotLocked);
    ensure!(now <= deadline, EscrowError::SlaDeadlineExpired);
    ensure!(
        params.payload_preimage_bytes.len() >= MIN_PAYLOAD_BYTES,
        EscrowError::PayloadTooShort
    );
    ensure!(
        params.schema_hash == expected_schema_hash,
        EscrowError::SchemaHashMismatch
    );
    ensure!(
        contains_subslice(&params.payload_preimage_bytes, &required_field_marker),
        EscrowError::MissingRequiredFieldMarker
    );

    let computed_sha256 = crypto_primitives
        .hash_sha2_256(&params.payload_preimage_bytes)
        .0;

    let commitment = committed_hash.ok_or(EscrowError::DeliveryCommitmentMissing)?;
    ensure!(computed_sha256 == commitment, EscrowError::PreimageHashMismatch);
    if let Some(expected) = params.committed_payload_sha256 {
        ensure!(computed_sha256 == expected, EscrowError::PreimageHashMismatch);
    }

    if let Some(mut r) = host.state_mut().escrows.get_mut(&params.order_id) {
        r.status = EscrowStatus::Released;
    }

    match payment_rail {
        PaymentRail::Cis2Teurq => {
            transfer_teurq_out(host, ctx.self_address(), seller_account, amount_minor)?;
        }
        PaymentRail::NativeCcd => {
            host.invoke_transfer(&seller_account, Amount::from_micro_ccd(amount_minor))
                .map_err(|_| EscrowError::NativeTransferFailed)?;
        }
    }

    let state = host.state_mut();
    let receipt_id = state.next_receipt_id;
    state.next_receipt_id = receipt_id.saturating_add(1);

    let receipt = EscrowReceipt {
        receipt_id,
        order_id: params.order_id,
        buyer_principal,
        seller_account,
        seller_badge_id,
        amount_minor,
        payload_sha256: computed_sha256,
        settled_at: now,
        outcome: EscrowOutcome::Released,
    };
    let _ = state.receipts.insert(params.order_id, receipt.clone());
    Ok(receipt)
}

/// Permissionless after SLA deadline; always refunds directly to `buyer_principal`.
#[receive(
    contract = "clearance_escrow",
    name = "claim_timeout_refund",
    parameter = "OrderIdParam",
    return_value = "EscrowReceipt",
    error = "EscrowError",
    mutable
)]
pub fn claim_timeout_refund(
    ctx: &ReceiveContext,
    host: &mut Host<EscrowState>,
) -> Result<EscrowReceipt, EscrowError> {
    let params: OrderIdParam = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();

    let (buyer_principal, seller_account, seller_badge_id, amount_minor, payment_rail, deadline, status) = {
        let r = host
            .state()
            .escrows
            .get(&params.order_id)
            .ok_or(EscrowError::OrderNotFound)?;
        (
            r.buyer_principal,
            r.seller_account,
            r.seller_badge_id.clone(),
            r.amount_minor,
            r.payment_rail,
            r.deadline,
            r.status,
        )
    };

    ensure!(status == EscrowStatus::Locked, EscrowError::EscrowNotLocked);
    ensure!(now > deadline, EscrowError::SlaDeadlineNotYetExpired);

    if let Some(mut r) = host.state_mut().escrows.get_mut(&params.order_id) {
        r.status = EscrowStatus::Refunded;
    }

    match payment_rail {
        PaymentRail::Cis2Teurq => {
            transfer_teurq_out(host, ctx.self_address(), buyer_principal, amount_minor)?;
        }
        PaymentRail::NativeCcd => {
            host.invoke_transfer(&buyer_principal, Amount::from_micro_ccd(amount_minor))
                .map_err(|_| EscrowError::NativeTransferFailed)?;
        }
    }

    let state = host.state_mut();
    let receipt_id = state.next_receipt_id;
    state.next_receipt_id = receipt_id.saturating_add(1);

    let receipt = EscrowReceipt {
        receipt_id,
        order_id: params.order_id,
        buyer_principal,
        seller_account,
        seller_badge_id,
        amount_minor,
        payload_sha256: [0u8; 32],
        settled_at: now,
        outcome: EscrowOutcome::SlashedTimeout,
    };
    let _ = state.receipts.insert(params.order_id, receipt.clone());
    Ok(receipt)
}

#[receive(
    contract = "clearance_escrow",
    name = "get_escrow_receipt",
    parameter = "OrderIdParam",
    return_value = "EscrowReceipt",
    error = "EscrowError"
)]
pub fn get_escrow_receipt(
    ctx: &ReceiveContext,
    host: &Host<EscrowState>,
) -> Result<EscrowReceipt, EscrowError> {
    let params: OrderIdParam = ctx.parameter_cursor().get()?;
    host.state()
        .receipts
        .get(&params.order_id)
        .map(|r| r.clone())
        .ok_or(EscrowError::ReceiptNotFound)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUYER: AccountAddress = AccountAddress([1u8; 32]);
    const SELLER: AccountAddress = AccountAddress([2u8; 32]);

    #[test]
    fn verifies_marker_and_payload_bounds() {
        let valid = br#"{"telemetry":[{"site":"EGLL","wind":12}]}"#;
        assert!(valid.len() >= MIN_PAYLOAD_BYTES);
        assert!(contains_subslice(valid, br#""telemetry":"#));
        assert!(contains_subslice(valid, b""));
        assert!(!contains_subslice(br#"{"error":"empty"}"#, br#""telemetry":"#));
        assert!(b"{}".len() < MIN_PAYLOAD_BYTES);
    }

    #[test]
    fn round_trips_receipt_and_clearance_wire_types() {
        let receipt = EscrowReceipt {
            receipt_id: 1,
            order_id: 42,
            buyer_principal: BUYER,
            seller_account: SELLER,
            seller_badge_id: "12802:0:104".to_string(),
            amount_minor: 25_000_000,
            payload_sha256: [0x55; 32],
            settled_at: Timestamp::from_timestamp_millis(1_010_000),
            outcome: EscrowOutcome::Released,
        };
        let encoded = to_bytes(&receipt);
        let decoded: EscrowReceipt = from_bytes(&encoded).expect("decode receipt");
        assert_eq!(decoded, receipt);

        let req = SwarmConsumeClearanceRequest {
            principal: BUYER,
            sub_agent_key: vec![0x42; 32],
            order_id: 42,
            seller_account: SELLER,
            seller_badge_hash: [3; 32],
            domain_hash: [4; 32],
            amount_minor: 25_000_000,
            category_bit: 1,
            tx_expiry_timestamp: Timestamp::from_timestamp_millis(1_035_000),
        };
        let encoded_req = to_bytes(&req);
        let decoded_req: SwarmConsumeClearanceRequest =
            from_bytes(&encoded_req).expect("decode clearance request");
        assert_eq!(decoded_req, req);
    }
}
