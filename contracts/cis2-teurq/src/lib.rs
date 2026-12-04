#![cfg_attr(target_arch = "wasm32", no_std)]

use concordium_cis2::*;
use concordium_std::*;

/// 10,000.00 tEURQ in 6-decimal minor units.
pub const MAX_FAUCET_MINT_MINOR: u64 = 10_000_000_000;

pub type ContractTokenId = TokenIdUnit;
pub type ContractTokenAmount = TokenAmountU64;
pub type TeurqEvent = Cis2Event<ContractTokenId, ContractTokenAmount>;

#[derive(Serialize, SchemaType, Clone, Copy, Debug, PartialEq, Eq)]
pub struct FaucetMintParams {
    pub amount: u64,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct InitTeurqParams {
    pub metadata_url: String,
    pub metadata_hash: Option<[u8; 32]>,
}

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct TeurqState<S = StateApi> {
    pub balances: StateMap<Address, u64, S>,
    pub operators: StateSet<(Address, Address), S>,
    pub total_supply_minor: u64,
    pub metadata_url: String,
    pub metadata_hash: Option<[u8; 32]>,
}

#[derive(Debug, PartialEq, Eq, Reject, Serialize, SchemaType)]
pub enum CustomTeurqError {
    #[from(ParseError)]
    ParseParams,
    LogFull,
    LogMalformed,
    ZeroFaucetAmount,
    ExceedsMaxFaucetMintPerCall,
    SupplyOverflow,
    ReceiverContractInvokeFailed,
}

pub type ContractError = Cis2Error<CustomTeurqError>;
pub type ContractResult<A> = Result<A, ContractError>;

impl From<LogError> for CustomTeurqError {
    fn from(err: LogError) -> Self {
        match err {
            LogError::Full => Self::LogFull,
            LogError::Malformed => Self::LogMalformed,
        }
    }
}

impl From<CustomTeurqError> for ContractError {
    fn from(err: CustomTeurqError) -> Self {
        Cis2Error::Custom(err)
    }
}

#[init(
    contract = "clearance_cis2_teurq",
    parameter = "InitTeurqParams",
    event = "TeurqEvent",
    enable_logger
)]
pub fn init(
    ctx: &InitContext,
    state_builder: &mut StateBuilder,
    logger: &mut Logger,
) -> InitResult<TeurqState> {
    let params: InitTeurqParams = if ctx.parameter_cursor().size() > 0 {
        ctx.parameter_cursor().get()?
    } else {
        InitTeurqParams {
            metadata_url: "https://clearance.concordium.testnet/.well-known/teurq-metadata.json"
                .to_string(),
            metadata_hash: None,
        }
    };

    let deployer = Address::Account(ctx.init_origin());
    let mut balances = state_builder.new_map();
    let _ = balances.insert(deployer, MAX_FAUCET_MINT_MINOR);

    logger.log(&Cis2Event::Mint(MintEvent {
        token_id: TokenIdUnit(),
        amount: TokenAmountU64(MAX_FAUCET_MINT_MINOR),
        owner: deployer,
    }))?;

    logger.log(&Cis2Event::TokenMetadata::<_, ContractTokenAmount>(
        TokenMetadataEvent {
            token_id: TokenIdUnit(),
            metadata_url: MetadataUrl {
                url: params.metadata_url.clone(),
                hash: params.metadata_hash,
            },
        },
    ))?;

    Ok(TeurqState {
        balances,
        operators: state_builder.new_set(),
        total_supply_minor: MAX_FAUCET_MINT_MINOR,
        metadata_url: params.metadata_url,
        metadata_hash: params.metadata_hash,
    })
}

/// Self-serve testnet faucet because Protocol-Level Tokens cannot be locked in smart contracts yet.
#[receive(
    contract = "clearance_cis2_teurq",
    name = "faucet_mint",
    parameter = "FaucetMintParams",
    error = "ContractError",
    enable_logger,
    mutable
)]
pub fn faucet_mint(
    ctx: &ReceiveContext,
    host: &mut Host<TeurqState>,
    logger: &mut Logger,
) -> ContractResult<()> {
    let params: FaucetMintParams = ctx.parameter_cursor().get().map_err(CustomTeurqError::from)?;
    validate_faucet_amount(params.amount)?;

    let recipient = ctx.sender();
    let state = host.state_mut();
    state.total_supply_minor = state
        .total_supply_minor
        .checked_add(params.amount)
        .ok_or(CustomTeurqError::SupplyOverflow)?;

    let current = state.balances.get(&recipient).map(|b| *b).unwrap_or(0);
    let updated = current
        .checked_add(params.amount)
        .ok_or(CustomTeurqError::SupplyOverflow)?;
    let _ = state.balances.insert(recipient, updated);

    logger
        .log(&Cis2Event::Mint(MintEvent {
            token_id: TokenIdUnit(),
            amount: TokenAmountU64(params.amount),
            owner: recipient,
        }))
        .map_err(CustomTeurqError::from)?;
    Ok(())
}

fn validate_faucet_amount(amount: u64) -> ContractResult<()> {
    ensure!(amount > 0, CustomTeurqError::ZeroFaucetAmount.into());
    ensure!(
        amount <= MAX_FAUCET_MINT_MINOR,
        CustomTeurqError::ExceedsMaxFaucetMintPerCall.into()
    );
    Ok(())
}

#[receive(
    contract = "clearance_cis2_teurq",
    name = "transfer",
    parameter = "TransferParams<ContractTokenId, ContractTokenAmount>",
    error = "ContractError",
    enable_logger,
    mutable
)]
pub fn transfer(
    ctx: &ReceiveContext,
    host: &mut Host<TeurqState>,
    logger: &mut Logger,
) -> ContractResult<()> {
    let TransferParams(transfers): TransferParams<ContractTokenId, ContractTokenAmount> =
        ctx.parameter_cursor().get().map_err(CustomTeurqError::from)?;
    let sender = ctx.sender();

    for Transfer {
        token_id,
        amount,
        from,
        to,
        data,
    } in transfers
    {
        let authorized = from == sender || host.state().operators.contains(&(from, sender));
        ensure!(authorized, ContractError::Unauthorized);

        if amount.0 > 0 {
            let from_balance = host.state().balances.get(&from).map(|b| *b).unwrap_or(0);
            ensure!(from_balance >= amount.0, ContractError::InsufficientFunds);

            let _ = host.state_mut().balances.insert(from, from_balance - amount.0);

            let to_addr = to.address();
            let to_balance = host.state().balances.get(&to_addr).map(|b| *b).unwrap_or(0);
            let new_to_balance = to_balance
                .checked_add(amount.0)
                .ok_or(CustomTeurqError::SupplyOverflow)?;
            let _ = host.state_mut().balances.insert(to_addr, new_to_balance);
        }

        logger
            .log(&Cis2Event::Transfer(TransferEvent {
                token_id,
                amount,
                from,
                to: to.address(),
            }))
            .map_err(CustomTeurqError::from)?;

        if let Receiver::Contract(target_contract, entrypoint_name) = to {
            let raw_ep: &str = entrypoint_name.as_entrypoint_name().into();
            if !raw_ep.is_empty() {
                let hook = OnReceivingCis2Params {
                    token_id,
                    amount,
                    from,
                    data,
                };
                host.invoke_contract(
                    &target_contract,
                    &hook,
                    entrypoint_name.as_entrypoint_name(),
                    Amount::zero(),
                )
                .map_err(|_| CustomTeurqError::ReceiverContractInvokeFailed)?;
            }
        }
    }

    Ok(())
}

#[receive(
    contract = "clearance_cis2_teurq",
    name = "updateOperator",
    parameter = "UpdateOperatorParams",
    error = "ContractError",
    enable_logger,
    mutable
)]
pub fn update_operator(
    ctx: &ReceiveContext,
    host: &mut Host<TeurqState>,
    logger: &mut Logger,
) -> ContractResult<()> {
    let UpdateOperatorParams(updates): UpdateOperatorParams =
        ctx.parameter_cursor().get().map_err(CustomTeurqError::from)?;
    let sender = ctx.sender();
    let state = host.state_mut();

    for UpdateOperator { update, operator } in updates {
        match update {
            OperatorUpdate::Add => {
                let _ = state.operators.insert((sender, operator));
            }
            OperatorUpdate::Remove => {
                let _ = state.operators.remove(&(sender, operator));
            }
        }

        logger
            .log(
                &Cis2Event::<ContractTokenId, ContractTokenAmount>::UpdateOperator(
                    UpdateOperatorEvent {
                        update,
                        owner: sender,
                        operator,
                    },
                ),
            )
            .map_err(CustomTeurqError::from)?;
    }

    Ok(())
}

#[receive(
    contract = "clearance_cis2_teurq",
    name = "balanceOf",
    parameter = "BalanceOfQueryParams<ContractTokenId>",
    return_value = "BalanceOfQueryResponse<ContractTokenAmount>",
    error = "ContractError"
)]
pub fn balance_of(
    ctx: &ReceiveContext,
    host: &Host<TeurqState>,
) -> ContractResult<BalanceOfQueryResponse<ContractTokenAmount>> {
    let params: BalanceOfQueryParams<ContractTokenId> =
        ctx.parameter_cursor().get().map_err(CustomTeurqError::from)?;
    let results = params
        .queries
        .into_iter()
        .map(|q| TokenAmountU64(host.state().balances.get(&q.address).map(|b| *b).unwrap_or(0)))
        .collect();
    Ok(BalanceOfQueryResponse(results))
}

#[receive(
    contract = "clearance_cis2_teurq",
    name = "operatorOf",
    parameter = "OperatorOfQueryParams",
    return_value = "OperatorOfQueryResponse",
    error = "ContractError"
)]
pub fn operator_of(
    ctx: &ReceiveContext,
    host: &Host<TeurqState>,
) -> ContractResult<OperatorOfQueryResponse> {
    let params: OperatorOfQueryParams =
        ctx.parameter_cursor().get().map_err(CustomTeurqError::from)?;
    let results = params
        .queries
        .into_iter()
        .map(|q| host.state().operators.contains(&(q.owner, q.address)))
        .collect();
    Ok(OperatorOfQueryResponse(results))
}

#[receive(
    contract = "clearance_cis2_teurq",
    name = "tokenMetadata",
    parameter = "TokenMetadataQueryParams<ContractTokenId>",
    return_value = "TokenMetadataQueryResponse",
    error = "ContractError"
)]
pub fn token_metadata(
    ctx: &ReceiveContext,
    host: &Host<TeurqState>,
) -> ContractResult<TokenMetadataQueryResponse> {
    let params: TokenMetadataQueryParams<ContractTokenId> =
        ctx.parameter_cursor().get().map_err(CustomTeurqError::from)?;
    let meta = MetadataUrl {
        url: host.state().metadata_url.clone(),
        hash: host.state().metadata_hash,
    };
    let results = params.queries.into_iter().map(|_| meta.clone()).collect();
    Ok(TokenMetadataQueryResponse(results))
}

#[receive(
    contract = "clearance_cis2_teurq",
    name = "supports",
    parameter = "SupportsQueryParams",
    return_value = "SupportsQueryResponse",
    error = "ContractError"
)]
pub fn supports(
    ctx: &ReceiveContext,
    _host: &Host<TeurqState>,
) -> ContractResult<SupportsQueryResponse> {
    let params: SupportsQueryParams =
        ctx.parameter_cursor().get().map_err(CustomTeurqError::from)?;
    let results: Vec<_> = params
        .queries
        .into_iter()
        .map(|id| {
            let ok = matches!(
                id.as_standard_identifier(),
                CIS0_STANDARD_IDENTIFIER | CIS2_STANDARD_IDENTIFIER
            );
            if ok {
                SupportResult::Support
            } else {
                SupportResult::NoSupport
            }
        })
        .collect();
    Ok(SupportsQueryResponse::from(results))
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUYER: AccountAddress = AccountAddress([2u8; 32]);
    const SELLER: AccountAddress = AccountAddress([3u8; 32]);

    #[test]
    fn enforces_faucet_mint_bounds() {
        assert_eq!(
            validate_faucet_amount(0),
            Err(Cis2Error::Custom(CustomTeurqError::ZeroFaucetAmount))
        );
        assert!(validate_faucet_amount(5_000_000_000).is_ok());
        assert!(validate_faucet_amount(MAX_FAUCET_MINT_MINOR).is_ok());
        assert_eq!(
            validate_faucet_amount(MAX_FAUCET_MINT_MINOR + 1),
            Err(Cis2Error::Custom(CustomTeurqError::ExceedsMaxFaucetMintPerCall))
        );
    }

    #[test]
    fn round_trips_cis2_transfer_and_query_params() {
        let tx = TransferParams(vec![Transfer {
            token_id: TokenIdUnit(),
            amount: TokenAmountU64(250_000_000),
            from: Address::Account(BUYER),
            to: Receiver::from_account(SELLER),
            data: AdditionalData::empty(),
        }]);
        let encoded = to_bytes(&tx);
        let decoded: TransferParams<ContractTokenId, ContractTokenAmount> =
            from_bytes(&encoded).expect("decode transfer");
        assert_eq!(decoded.0[0].amount, TokenAmountU64(250_000_000));

        let bal = BalanceOfQueryParams {
            queries: vec![BalanceOfQuery {
                token_id: TokenIdUnit(),
                address: Address::Account(BUYER),
            }],
        };
        let encoded_bal = to_bytes(&bal);
        let decoded_bal: BalanceOfQueryParams<ContractTokenId> =
            from_bytes(&encoded_bal).expect("decode balance query");
        assert_eq!(decoded_bal.queries.len(), 1);
    }
}
