#![cfg_attr(target_arch = "wasm32", no_std)]

use concordium_std::*;

pub const DAY_WINDOW_MS: u64 = 86_400_000;
pub const MAX_AGENTS_PER_PRINCIPAL: u32 = 2_000;

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExternalChainType {
    EvmSecp256k1,
    SolanaEd25519,
}

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubAgentStatus {
    Active,
    Revoked,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct SubAgentPolicy {
    pub chain_type: ExternalChainType,
    pub status: SubAgentStatus,
    pub per_tx_cap_minor: u64,
    pub daily_cap_minor: u64,
    pub current_day_spent_minor: u64,
    pub day_window_start: Timestamp,
    pub allowed_categories: u32,
    pub expires_at: Timestamp,
    pub registered_epoch: u64,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct HighValueApproval {
    pub order_id: u64,
    pub seller_account: AccountAddress,
    pub seller_badge_hash: [u8; 32],
    pub domain_hash: [u8; 32],
    pub amount_minor: u64,
    pub expires_at: Timestamp,
    pub consumed: bool,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct InitSwarmParams {
    pub cis8004_badge_id: String,
    pub lei_credential_hash: [u8; 32],
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct RegisterSubAgentParams {
    pub sub_agent_key: Vec<u8>,
    pub chain_type: ExternalChainType,
    pub per_tx_cap_minor: u64,
    pub daily_cap_minor: u64,
    pub allowed_categories: u32,
    pub expires_at: Timestamp,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct ApproveHighValueOrderParams {
    pub order_id: u64,
    pub seller_account: AccountAddress,
    pub seller_badge_hash: [u8; 32],
    pub domain_hash: [u8; 32],
    pub amount_minor: u64,
    pub expires_at: Timestamp,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct RevokeSubAgentParams {
    pub sub_agent_key: Vec<u8>,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct VerifyClearanceParams {
    pub principal: AccountAddress,
    pub sub_agent_key: Vec<u8>,
    pub order_id: u64,
    pub amount_minor: u64,
    pub category_bit: u32,
    pub tx_expiry_timestamp: Timestamp,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct ConsumeClearanceParams {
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

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct ClearanceVerificationResult {
    pub cleared: bool,
    pub used_high_value_approval: bool,
    pub remaining_daily_cap_minor: u64,
    pub swarm_epoch: u64,
    pub cis8004_badge_id: String,
    pub lei_credential_hash: [u8; 32],
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct SwarmStatusView {
    pub principal_owner: AccountAddress,
    pub swarm_epoch: u64,
    pub global_kill_switch: bool,
    pub active_agent_count: u32,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub enum SwarmEvent {
    SubAgentRegistered {
        key: Vec<u8>,
        chain_type: ExternalChainType,
        per_tx_cap_minor: u64,
        daily_cap_minor: u64,
        epoch: u64,
    },
    SubAgentRevoked {
        key: Vec<u8>,
        epoch: u64,
    },
    KillSwitchActivated {
        owner: AccountAddress,
        previous_epoch: u64,
        new_epoch: u64,
        revoked_count: u32,
        timestamp: Timestamp,
    },
}

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct SwarmRegistryState<S = StateApi> {
    pub principal_owner: AccountAddress,
    pub escrow: Option<ContractAddress>,
    pub cis8004_badge_id: String,
    pub lei_credential_hash: [u8; 32],
    pub swarm_epoch: u64,
    pub global_kill_switch: bool,
    pub active_agent_count: u32,
    pub sub_agents: StateMap<Vec<u8>, SubAgentPolicy, S>,
    pub high_value_approvals: StateMap<u64, HighValueApproval, S>,
}

#[derive(Debug, PartialEq, Eq, Reject, Serialize, SchemaType)]
pub enum SwarmError {
    #[from(ParseError)]
    ParseParams,
    LogError,
    UnauthorizedPrincipal,
    ContractSenderNotAllowed,
    InvalidSubAgentKeyLength,
    InvalidCapConfiguration,
    InvalidCategoryMask,
    DelegationAlreadyExpired,
    SwarmCapacityExceeded,
    GlobalKillSwitchActive,
    TransactionExpired,
    PrincipalMismatch,
    SubAgentNotFound,
    SubAgentRevoked,
    SubAgentEpochStale,
    SubAgentDelegationExpired,
    CategoryNotAllowed,
    ExceedsPerTxCapWithoutApproval,
    HighValueApprovalExpired,
    HighValueApprovalAlreadyConsumed,
    HighValueApprovalAmountMismatch,
    HighValueApprovalTargetMismatch,
    DailyCapExceeded,
    ArithmeticOverflow,
    EscrowAlreadyLinked,
    UnauthorizedEscrow,
}

impl From<LogError> for SwarmError {
    fn from(_: LogError) -> Self {
        Self::LogError
    }
}

fn validate_key_length(key: &[u8], chain_type: ExternalChainType) -> Result<(), SwarmError> {
    let valid = match chain_type {
        ExternalChainType::EvmSecp256k1 => key.len() == 20 || key.len() == 33,
        ExternalChainType::SolanaEd25519 => key.len() == 32,
    };
    ensure!(valid, SwarmError::InvalidSubAgentKeyLength);
    Ok(())
}

fn ensure_owner(sender: Address, owner: AccountAddress) -> Result<(), SwarmError> {
    match sender {
        Address::Account(acc) if acc == owner => Ok(()),
        Address::Account(_) => Err(SwarmError::UnauthorizedPrincipal),
        Address::Contract(_) => Err(SwarmError::ContractSenderNotAllowed),
    }
}

#[init(contract = "clearance_swarm_registry", parameter = "InitSwarmParams")]
pub fn init(
    ctx: &InitContext,
    state_builder: &mut StateBuilder,
) -> Result<SwarmRegistryState, SwarmError> {
    let params: InitSwarmParams = ctx.parameter_cursor().get()?;
    ensure!(!params.cis8004_badge_id.is_empty(), SwarmError::ParseParams);

    Ok(SwarmRegistryState {
        escrow: None,
        principal_owner: ctx.init_origin(),
        cis8004_badge_id: params.cis8004_badge_id,
        lei_credential_hash: params.lei_credential_hash,
        swarm_epoch: 1,
        global_kill_switch: false,
        active_agent_count: 0,
        sub_agents: state_builder.new_map(),
        high_value_approvals: state_builder.new_map(),
    })
}

#[receive(
    contract = "clearance_swarm_registry",
    name = "register_sub_agent",
    parameter = "RegisterSubAgentParams",
    error = "SwarmError",
    enable_logger,
    mutable
)]
pub fn register_sub_agent(
    ctx: &ReceiveContext,
    host: &mut Host<SwarmRegistryState>,
    logger: &mut Logger,
) -> Result<(), SwarmError> {
    ensure_owner(ctx.sender(), host.state().principal_owner)?;
    let params: RegisterSubAgentParams = ctx.parameter_cursor().get()?;
    validate_key_length(&params.sub_agent_key, params.chain_type)?;

    ensure!(
        params.per_tx_cap_minor > 0 && params.daily_cap_minor >= params.per_tx_cap_minor,
        SwarmError::InvalidCapConfiguration
    );
    ensure!(params.allowed_categories > 0, SwarmError::InvalidCategoryMask);

    let now = ctx.metadata().slot_time();
    ensure!(params.expires_at > now, SwarmError::DelegationAlreadyExpired);

    let state = host.state_mut();
    ensure!(!state.global_kill_switch, SwarmError::GlobalKillSwitchActive);

    let current_epoch = state.swarm_epoch;
    let already_active = state
        .sub_agents
        .get(&params.sub_agent_key)
        .is_some_and(|p| p.status == SubAgentStatus::Active && p.registered_epoch == current_epoch);

    if !already_active {
        ensure!(
            state.active_agent_count < MAX_AGENTS_PER_PRINCIPAL,
            SwarmError::SwarmCapacityExceeded
        );
        state.active_agent_count += 1;
    }

    let policy = SubAgentPolicy {
        chain_type: params.chain_type,
        status: SubAgentStatus::Active,
        per_tx_cap_minor: params.per_tx_cap_minor,
        daily_cap_minor: params.daily_cap_minor,
        current_day_spent_minor: 0,
        day_window_start: now,
        allowed_categories: params.allowed_categories,
        expires_at: params.expires_at,
        registered_epoch: current_epoch,
    };

    let _ = state.sub_agents.insert(params.sub_agent_key.clone(), policy);

    logger.log(&SwarmEvent::SubAgentRegistered {
        key: params.sub_agent_key,
        chain_type: params.chain_type,
        per_tx_cap_minor: params.per_tx_cap_minor,
        daily_cap_minor: params.daily_cap_minor,
        epoch: current_epoch,
    })?;
    Ok(())
}

#[receive(
    contract = "clearance_swarm_registry",
    name = "approve_high_value_order",
    parameter = "ApproveHighValueOrderParams",
    error = "SwarmError",
    mutable
)]
pub fn approve_high_value_order(
    ctx: &ReceiveContext,
    host: &mut Host<SwarmRegistryState>,
) -> Result<(), SwarmError> {
    ensure_owner(ctx.sender(), host.state().principal_owner)?;
    let params: ApproveHighValueOrderParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    ensure!(params.amount_minor > 0, SwarmError::InvalidCapConfiguration);
    ensure!(params.expires_at >= now, SwarmError::HighValueApprovalExpired);

    let approval = HighValueApproval {
        order_id: params.order_id,
        seller_account: params.seller_account,
        seller_badge_hash: params.seller_badge_hash,
        domain_hash: params.domain_hash,
        amount_minor: params.amount_minor,
        expires_at: params.expires_at,
        consumed: false,
    };
    let _ = host.state_mut().high_value_approvals.insert(params.order_id, approval);
    Ok(())
}

#[receive(
    contract = "clearance_swarm_registry",
    name = "revoke_sub_agent",
    parameter = "RevokeSubAgentParams",
    error = "SwarmError",
    enable_logger,
    mutable
)]
pub fn revoke_sub_agent(
    ctx: &ReceiveContext,
    host: &mut Host<SwarmRegistryState>,
    logger: &mut Logger,
) -> Result<(), SwarmError> {
    ensure_owner(ctx.sender(), host.state().principal_owner)?;
    let params: RevokeSubAgentParams = ctx.parameter_cursor().get()?;

    let state = host.state_mut();
    let epoch = state.swarm_epoch;
    let was_active = {
        let mut agent = state
            .sub_agents
            .get_mut(&params.sub_agent_key)
            .ok_or(SwarmError::SubAgentNotFound)?;
        let active = agent.status == SubAgentStatus::Active && agent.registered_epoch == epoch;
        agent.status = SubAgentStatus::Revoked;
        active
    };

    if was_active {
        state.active_agent_count = state.active_agent_count.saturating_sub(1);
    }

    logger.log(&SwarmEvent::SubAgentRevoked {
        key: params.sub_agent_key,
        epoch,
    })?;
    Ok(())
}

/// Invalidates all sub-agents in constant gas by advancing `swarm_epoch` and latching `global_kill_switch`.
#[receive(
    contract = "clearance_swarm_registry",
    name = "revoke_all_swarm",
    error = "SwarmError",
    enable_logger,
    mutable
)]
pub fn revoke_all_swarm(
    ctx: &ReceiveContext,
    host: &mut Host<SwarmRegistryState>,
    logger: &mut Logger,
) -> Result<(), SwarmError> {
    ensure_owner(ctx.sender(), host.state().principal_owner)?;

    let state = host.state_mut();
    let previous_epoch = state.swarm_epoch;
    let new_epoch = previous_epoch
        .checked_add(1)
        .ok_or(SwarmError::ArithmeticOverflow)?;
    let revoked_count = state.active_agent_count;

    state.swarm_epoch = new_epoch;
    state.global_kill_switch = true;
    state.active_agent_count = 0;

    logger.log(&SwarmEvent::KillSwitchActivated {
        owner: state.principal_owner,
        previous_epoch,
        new_epoch,
        revoked_count,
        timestamp: ctx.metadata().slot_time(),
    })?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn compute_window_spend(
    now: Timestamp,
    day_window_start: Timestamp,
    current_day_spent_minor: u64,
) -> (Timestamp, u64) {
    let elapsed_ms = now
        .duration_since(day_window_start)
        .map(|d| d.millis())
        .unwrap_or(0);
    if elapsed_ms >= DAY_WINDOW_MS {
        (now, 0)
    } else {
        (day_window_start, current_day_spent_minor)
    }
}

#[allow(clippy::too_many_arguments)]
fn evaluate_clearance(
    state: &SwarmRegistryState,
    now: Timestamp,
    principal: AccountAddress,
    sub_agent_key: &Vec<u8>,
    order_id: u64,
    amount_minor: u64,
    category_bit: u32,
    tx_expiry_timestamp: Timestamp,
    expected_seller: Option<(AccountAddress, [u8; 32], [u8; 32])>,
) -> Result<(ClearanceVerificationResult, u64, Timestamp), SwarmError> {
    ensure!(now <= tx_expiry_timestamp, SwarmError::TransactionExpired);
    ensure!(!state.global_kill_switch, SwarmError::GlobalKillSwitchActive);
    ensure!(principal == state.principal_owner, SwarmError::PrincipalMismatch);

    let policy = state
        .sub_agents
        .get(sub_agent_key)
        .ok_or(SwarmError::SubAgentNotFound)?;

    ensure!(
        policy.registered_epoch == state.swarm_epoch,
        SwarmError::SubAgentEpochStale
    );
    ensure!(
        policy.status == SubAgentStatus::Active,
        SwarmError::SubAgentRevoked
    );
    ensure!(now <= policy.expires_at, SwarmError::SubAgentDelegationExpired);

    if category_bit != 0 {
        ensure!(
            policy.allowed_categories & category_bit != 0,
            SwarmError::CategoryNotAllowed
        );
    }

    let (window_start, spent) = compute_window_spend(
        now,
        policy.day_window_start,
        policy.current_day_spent_minor,
    );

    if amount_minor <= policy.per_tx_cap_minor {
        let new_spent = spent
            .checked_add(amount_minor)
            .ok_or(SwarmError::ArithmeticOverflow)?;
        ensure!(new_spent <= policy.daily_cap_minor, SwarmError::DailyCapExceeded);
        let remaining = policy.daily_cap_minor - new_spent;

        return Ok((
            ClearanceVerificationResult {
                cleared: true,
                used_high_value_approval: false,
                remaining_daily_cap_minor: remaining,
                swarm_epoch: state.swarm_epoch,
                cis8004_badge_id: state.cis8004_badge_id.clone(),
                lei_credential_hash: state.lei_credential_hash,
            },
            new_spent,
            window_start,
        ));
    }

    let approval = state
        .high_value_approvals
        .get(&order_id)
        .ok_or(SwarmError::ExceedsPerTxCapWithoutApproval)?;
    ensure!(!approval.consumed, SwarmError::HighValueApprovalAlreadyConsumed);
    ensure!(now <= approval.expires_at, SwarmError::HighValueApprovalExpired);
    ensure!(
        approval.amount_minor == amount_minor,
        SwarmError::HighValueApprovalAmountMismatch
    );

    if let Some((seller_acc, badge_hash, dom_hash)) = expected_seller {
        ensure!(
            approval.seller_account == seller_acc
                && approval.seller_badge_hash == badge_hash
                && approval.domain_hash == dom_hash,
            SwarmError::HighValueApprovalTargetMismatch
        );
    }

    let new_spent = spent
        .checked_add(amount_minor)
        .ok_or(SwarmError::ArithmeticOverflow)?;
    ensure!(new_spent <= policy.daily_cap_minor, SwarmError::DailyCapExceeded);
    Ok((
        ClearanceVerificationResult {
            cleared: true,
            used_high_value_approval: true,
            remaining_daily_cap_minor: policy.daily_cap_minor - new_spent,
            swarm_epoch: state.swarm_epoch,
            cis8004_badge_id: state.cis8004_badge_id.clone(),
            lei_credential_hash: state.lei_credential_hash,
        },
        new_spent,
        window_start,
    ))
}

#[receive(
    contract = "clearance_swarm_registry",
    name = "verify_execution_clearance",
    parameter = "VerifyClearanceParams",
    return_value = "ClearanceVerificationResult",
    error = "SwarmError"
)]
pub fn verify_execution_clearance(
    ctx: &ReceiveContext,
    host: &Host<SwarmRegistryState>,
) -> Result<ClearanceVerificationResult, SwarmError> {
    let params: VerifyClearanceParams = ctx.parameter_cursor().get()?;
    let (result, _, _) = evaluate_clearance(
        host.state(),
        ctx.metadata().slot_time(),
        params.principal,
        &params.sub_agent_key,
        params.order_id,
        params.amount_minor,
        params.category_bit,
        params.tx_expiry_timestamp,
        None,
    )?;
    Ok(result)
}

fn ensure_linked_escrow(sender: Address, escrow: Option<ContractAddress>) -> Result<(), SwarmError> {
    ensure!(escrow.map(Address::Contract) == Some(sender), SwarmError::UnauthorizedEscrow);
    Ok(())
}

#[receive(
    contract = "clearance_swarm_registry",
    name = "link_escrow",
    parameter = "ContractAddress",
    error = "SwarmError",
    mutable
)]
pub fn link_escrow(ctx: &ReceiveContext, host: &mut Host<SwarmRegistryState>) -> Result<(), SwarmError> {
    ensure_owner(ctx.sender(), host.state().principal_owner)?;
    ensure!(host.state().escrow.is_none(), SwarmError::EscrowAlreadyLinked);
    let address = ctx.parameter_cursor().get()?;
    host.state_mut().escrow = Some(address);
    Ok(())
}

#[receive(
    contract = "clearance_swarm_registry",
    name = "consume_execution_clearance",
    parameter = "ConsumeClearanceParams",
    return_value = "ClearanceVerificationResult",
    error = "SwarmError",
    mutable
)]
pub fn consume_execution_clearance(
    ctx: &ReceiveContext,
    host: &mut Host<SwarmRegistryState>,
) -> Result<ClearanceVerificationResult, SwarmError> {
    ensure_linked_escrow(ctx.sender(), host.state().escrow)?;
    let params: ConsumeClearanceParams = ctx.parameter_cursor().get()?;
    let (result, new_spent, new_window_start) = evaluate_clearance(
        host.state(),
        ctx.metadata().slot_time(),
        params.principal,
        &params.sub_agent_key,
        params.order_id,
        params.amount_minor,
        params.category_bit,
        params.tx_expiry_timestamp,
        Some((
            params.seller_account,
            params.seller_badge_hash,
            params.domain_hash,
        )),
    )?;

    if result.used_high_value_approval {
        if let Some(mut approval) = host.state_mut().high_value_approvals.get_mut(&params.order_id)
        {
            approval.consumed = true;
        }
    }
    if let Some(mut policy) = host.state_mut().sub_agents.get_mut(&params.sub_agent_key) {
        policy.current_day_spent_minor = new_spent;
        policy.day_window_start = new_window_start;
    }

    Ok(result)
}

#[receive(
    contract = "clearance_swarm_registry",
    name = "get_swarm_status",
    return_value = "SwarmStatusView"
)]
pub fn get_swarm_status(
    _ctx: &ReceiveContext,
    host: &Host<SwarmRegistryState>,
) -> ReceiveResult<SwarmStatusView> {
    let s = host.state();
    Ok(SwarmStatusView {
        principal_owner: s.principal_owner,
        swarm_epoch: s.swarm_epoch,
        global_kill_switch: s.global_kill_switch,
        active_agent_count: s.active_agent_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PRINCIPAL: AccountAddress = AccountAddress([1u8; 32]);
    const ATTACKER: AccountAddress = AccountAddress([9u8; 32]);

    #[test]
    fn only_the_linked_escrow_can_consume_clearance() {
        let escrow = ContractAddress::new(123, 0);
        assert!(ensure_linked_escrow(Address::Contract(escrow), Some(escrow)).is_ok());
        assert_eq!(
            ensure_linked_escrow(Address::Contract(escrow), None),
            Err(SwarmError::UnauthorizedEscrow)
        );
        assert_eq!(
            ensure_linked_escrow(Address::Contract(ContractAddress::new(123, 1)), Some(escrow)),
            Err(SwarmError::UnauthorizedEscrow)
        );
        assert_eq!(
            ensure_linked_escrow(Address::Account(PRINCIPAL), Some(escrow)),
            Err(SwarmError::UnauthorizedEscrow)
        );
    }

    #[test]
    fn validates_external_key_lengths_and_ownership() {
        assert!(validate_key_length(&[0x02; 33], ExternalChainType::EvmSecp256k1).is_ok());
        assert!(validate_key_length(&[0x42; 20], ExternalChainType::EvmSecp256k1).is_ok());
        assert_eq!(
            validate_key_length(&[0x11; 32], ExternalChainType::EvmSecp256k1),
            Err(SwarmError::InvalidSubAgentKeyLength)
        );
        assert!(validate_key_length(&[0x77; 32], ExternalChainType::SolanaEd25519).is_ok());
        assert_eq!(
            validate_key_length(&[0x77; 20], ExternalChainType::SolanaEd25519),
            Err(SwarmError::InvalidSubAgentKeyLength)
        );
        assert!(ensure_owner(Address::Account(PRINCIPAL), PRINCIPAL).is_ok());
        assert_eq!(
            ensure_owner(Address::Account(ATTACKER), PRINCIPAL),
            Err(SwarmError::UnauthorizedPrincipal)
        );
    }

    #[test]
    fn resets_daily_spend_after_24h_window() {
        let start = Timestamp::from_timestamp_millis(1_000_000);
        let mid = Timestamp::from_timestamp_millis(1_000_000 + DAY_WINDOW_MS - 1);
        assert_eq!(compute_window_spend(mid, start, 50_000_000), (start, 50_000_000));

        let next = Timestamp::from_timestamp_millis(1_000_000 + DAY_WINDOW_MS);
        assert_eq!(compute_window_spend(next, start, 50_000_000), (next, 0));
    }

    #[test]
    fn round_trips_clearance_wire_params() {
        let params = VerifyClearanceParams {
            principal: PRINCIPAL,
            sub_agent_key: vec![0x42; 32],
            order_id: 9001,
            amount_minor: 500_000_000,
            category_bit: 0b01,
            tx_expiry_timestamp: Timestamp::from_timestamp_millis(1_035_000),
        };
        let encoded = to_bytes(&params);
        let decoded: VerifyClearanceParams = from_bytes(&encoded).expect("decode params");
        assert_eq!(decoded, params);

        let result = ClearanceVerificationResult {
            cleared: true,
            used_high_value_approval: true,
            remaining_daily_cap_minor: 150_000_000,
            swarm_epoch: 2,
            cis8004_badge_id: "12802:0:104".to_string(),
            lei_credential_hash: [0xAB; 32],
        };
        let encoded_res = to_bytes(&result);
        let decoded_res: ClearanceVerificationResult =
            from_bytes(&encoded_res).expect("decode result");
        assert_eq!(decoded_res, result);
        assert_eq!(MAX_AGENTS_PER_PRINCIPAL, 2_000);
    }
}
