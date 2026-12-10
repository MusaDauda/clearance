//! Executes the packaged contracts together, including rollback across calls.
use clearance_cis2_teurq::{ContractTokenAmount, InitTeurqParams};
use clearance_escrow::{
    CommitDeliveryParams, EscrowOutcome, EscrowReceipt, InitEscrowParams, LockEscrowParams,
    OrderIdParam, RevealDeliveryParams,
};
use clearance_swarm_registry::{
    ApproveHighValueOrderParams, ClearanceVerificationResult, ConsumeClearanceParams,
    ExternalChainType, InitSwarmParams, RegisterSubAgentParams, VerifyClearanceParams,
};
use concordium_cis2::{
    BalanceOfQuery, BalanceOfQueryParams, BalanceOfQueryResponse, OperatorUpdate, TokenIdUnit,
    UpdateOperator, UpdateOperatorParams,
};
use concordium_smart_contract_testing::*;
use concordium_std::Serial;
use sha2::{Digest, Sha256};
use std::path::PathBuf;

const BUYER: AccountAddress = AccountAddress([1; 32]);
const SELLER: AccountAddress = AccountAddress([2; 32]);
const ATTACKER: AccountAddress = AccountAddress([3; 32]);
const AGENT: [u8; 32] = [4; 32];
const DOMAIN: [u8; 32] = [5; 32];
const SCHEMA: [u8; 32] = [6; 32];
const ENERGY: Energy = Energy { energy: 100_000 };

fn sha256(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

fn init<P: Serial>(chain: &mut Chain, module: &str, name: &str, params: &P) -> ContractAddress {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist").join(module);
    let wasm = module_load_v1(path).expect("build contracts with scripts/build-contracts.ps1");
    let deployed = chain.module_deploy_v1(Signer::with_one_key(), BUYER, wasm).unwrap();
    chain.contract_init(
        Signer::with_one_key(),
        BUYER,
        ENERGY,
        InitContractPayload {
            mod_ref: deployed.module_reference,
            init_name: OwnedContractName::new_unchecked(format!("init_{name}")),
            param: OwnedParameter::from_serial(params).unwrap(),
            amount: Amount::zero(),
        },
    ).unwrap().contract_address
}

fn payload<P: Serial>(address: ContractAddress, receive_name: &str, params: &P) -> UpdateContractPayload {
    UpdateContractPayload {
        address,
        receive_name: OwnedReceiveName::new_unchecked(receive_name.to_string()),
        message: OwnedParameter::from_serial(params).unwrap(),
        amount: Amount::zero(),
    }
}

fn update<P: Serial>(
    chain: &mut Chain,
    sender: AccountAddress,
    address: ContractAddress,
    entrypoint: &str,
    params: &P,
) -> Result<ContractInvokeSuccess, ContractInvokeError> {
    chain.contract_update(
        Signer::with_one_key(),
        sender,
        Address::Account(sender),
        ENERGY,
        payload(address, entrypoint, params),
    )
}

fn balance(chain: &Chain, token: ContractAddress, owner: Address) -> u64 {
    let query = BalanceOfQueryParams {
        queries: vec![BalanceOfQuery { token_id: TokenIdUnit(), address: owner }],
    };
    let response = chain.contract_invoke(
        BUYER,
        Address::Account(BUYER),
        ENERGY,
        payload(token, "clearance_cis2_teurq.balanceOf", &query),
    ).unwrap();
    let parsed: BalanceOfQueryResponse<ContractTokenAmount> = response.parse_return_value().unwrap();
    parsed.0[0].0
}

fn clearance(chain: &Chain, swarm: ContractAddress, amount: u64) -> Result<ClearanceVerificationResult, ContractInvokeError> {
    let query = VerifyClearanceParams {
        principal: BUYER,
        sub_agent_key: AGENT.to_vec(),
        order_id: 999,
        amount_minor: amount,
        category_bit: 1,
        tx_expiry_timestamp: Timestamp::from_timestamp_millis(30_000),
    };
    let result = chain.contract_invoke(
        BUYER,
        Address::Account(BUYER),
        ENERGY,
        payload(swarm, "clearance_swarm_registry.verify_execution_clearance", &query),
    )?;
    Ok(result.parse_return_value().unwrap())
}

fn lock(order_id: u64, seller: AccountAddress, amount: u64) -> LockEscrowParams {
    LockEscrowParams {
        order_id,
        sub_agent_key: AGENT.to_vec(),
        seller_account: seller,
        seller_badge_id: "merchant-badge".into(),
        domain_hash: DOMAIN,
        amount_minor: amount,
        category_bit: 1,
        expected_schema_hash: SCHEMA,
        required_field_marker: b"telemetry".to_vec(),
        sla_duration_secs: 10,
        tx_expiry_timestamp: Timestamp::from_timestamp_millis(30_000),
    }
}

#[test]
fn failed_lock_rolls_back_authority_and_finalized_orders_release_or_refund_once() {
    let mut chain = Chain::new();
    for account in [BUYER, SELLER, ATTACKER] {
        chain.create_account(Account::new(account, Amount::from_ccd(1_000_000)));
    }
    let token = init(&mut chain, "clearance_cis2_teurq.wasm.v1", "clearance_cis2_teurq",
        &InitTeurqParams { metadata_url: "https://example.org/token.json".into(), metadata_hash: None });
    let swarm = init(&mut chain, "clearance_swarm_registry.wasm.v1", "clearance_swarm_registry",
        &InitSwarmParams { cis8004_badge_id: "test-badge".into(), lei_credential_hash: [0; 32] });
    let escrow = init(&mut chain, "clearance_escrow.wasm.v1", "clearance_escrow",
        &InitEscrowParams { swarm_registry_address: swarm, teurq_token_address: token });
    update(&mut chain, BUYER, swarm, "clearance_swarm_registry.link_escrow", &escrow).unwrap();
    update(&mut chain, BUYER, swarm, "clearance_swarm_registry.register_sub_agent", &RegisterSubAgentParams {
        sub_agent_key: AGENT.to_vec(), chain_type: ExternalChainType::SolanaEd25519,
        per_tx_cap_minor: 100, daily_cap_minor: 200, allowed_categories: 1,
        expires_at: Timestamp::from_timestamp_millis(100_000),
    }).unwrap();

    let direct_consume = ConsumeClearanceParams {
        principal: BUYER, sub_agent_key: AGENT.to_vec(), order_id: 9,
        seller_account: SELLER, seller_badge_hash: sha256(b"merchant-badge"),
        domain_hash: DOMAIN, amount_minor: 60, category_bit: 1,
        tx_expiry_timestamp: Timestamp::from_timestamp_millis(30_000),
    };
    assert!(update(&mut chain, ATTACKER, swarm, "clearance_swarm_registry.consume_execution_clearance", &direct_consume).is_err());
    let opening_balance = balance(&chain, token, Address::Account(BUYER));
    assert_eq!(clearance(&chain, swarm, 100).unwrap().remaining_daily_cap_minor, 100);

    // Missing CIS-2 operator permission makes the nested transfer fail after
    // clearance was consumed. The whole transaction must roll back.
    assert!(update(&mut chain, BUYER, escrow, "clearance_escrow.lock_escrow", &lock(1, SELLER, 60)).is_err());
    assert_eq!(balance(&chain, token, Address::Account(BUYER)), opening_balance);
    assert_eq!(clearance(&chain, swarm, 100).unwrap().remaining_daily_cap_minor, 100);

    let operator = UpdateOperatorParams(vec![UpdateOperator {
        update: OperatorUpdate::Add, operator: Address::Contract(escrow),
    }]);
    update(&mut chain, BUYER, token, "clearance_cis2_teurq.updateOperator", &operator).unwrap();
    update(&mut chain, BUYER, escrow, "clearance_escrow.lock_escrow", &lock(1, SELLER, 60)).unwrap();
    assert_eq!(balance(&chain, token, Address::Account(BUYER)), opening_balance - 60);
    assert_eq!(balance(&chain, token, Address::Contract(escrow)), 60);
    assert_eq!(clearance(&chain, swarm, 100).unwrap().remaining_daily_cap_minor, 40);

    let preimage = br#"{"telemetry":"valid delivery"}"#.to_vec();
    let reveal = RevealDeliveryParams {
        order_id: 1, payload_preimage_bytes: preimage.clone(), schema_hash: SCHEMA,
        committed_payload_sha256: None,
    };
    assert!(update(&mut chain, SELLER, escrow, "clearance_escrow.reveal_delivery", &reveal).is_err());
    let commit = CommitDeliveryParams { order_id: 1, committed_payload_sha256: sha256(&preimage) };
    assert!(update(&mut chain, ATTACKER, escrow, "clearance_escrow.commit_delivery", &commit).is_err());
    update(&mut chain, SELLER, escrow, "clearance_escrow.commit_delivery", &commit).unwrap();
    let release = update(&mut chain, SELLER, escrow, "clearance_escrow.reveal_delivery", &reveal).unwrap();
    let receipt: EscrowReceipt = release.parse_return_value().unwrap();
    assert_eq!(receipt.outcome, EscrowOutcome::Released);
    assert_eq!(balance(&chain, token, Address::Account(SELLER)), 60);
    assert!(update(&mut chain, SELLER, escrow, "clearance_escrow.reveal_delivery", &reveal).is_err());

    let approval = ApproveHighValueOrderParams {
        order_id: 2, seller_account: SELLER, seller_badge_hash: sha256(b"merchant-badge"),
        domain_hash: DOMAIN, amount_minor: 120, expires_at: Timestamp::from_timestamp_millis(30_000),
    };
    update(&mut chain, BUYER, swarm, "clearance_swarm_registry.approve_high_value_order", &approval).unwrap();
    assert!(update(&mut chain, BUYER, escrow, "clearance_escrow.lock_escrow", &lock(2, ATTACKER, 120)).is_err());
    update(&mut chain, BUYER, escrow, "clearance_escrow.lock_escrow", &lock(2, SELLER, 120)).unwrap();
    assert!(clearance(&chain, swarm, 21).is_err());
    assert!(update(&mut chain, BUYER, escrow, "clearance_escrow.lock_escrow", &lock(2, SELLER, 120)).is_err());
    let refund = OrderIdParam { order_id: 2 };
    assert!(update(&mut chain, ATTACKER, escrow, "clearance_escrow.claim_timeout_refund", &refund).is_err());
    chain.tick_block_time(Duration::from_millis(10_001)).unwrap();
    let refund_result = update(&mut chain, ATTACKER, escrow, "clearance_escrow.claim_timeout_refund", &refund).unwrap();
    let refund_receipt: EscrowReceipt = refund_result.parse_return_value().unwrap();
    assert_eq!(refund_receipt.outcome, EscrowOutcome::SlashedTimeout);
    assert_eq!(balance(&chain, token, Address::Account(BUYER)), opening_balance - 60);
    assert_eq!(balance(&chain, token, Address::Contract(escrow)), 0);
    assert!(update(&mut chain, ATTACKER, escrow, "clearance_escrow.claim_timeout_refund", &refund).is_err());
}
