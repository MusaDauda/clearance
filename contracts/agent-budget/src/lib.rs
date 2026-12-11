#![cfg_attr(target_arch = "wasm32", no_std)]
use concordium_cis2::*;
use concordium_std::*;

type Key = (AccountAddress, Vec<u8>);
#[derive(Serialize, SchemaType, Clone)]
pub struct Budget {
    pub balance: u64,
    pub auto_limit: u64,
    pub daily_limit: u64,
    pub spent: u64,
    pub day: u64,
}
#[derive(Serialize, SchemaType)]
pub struct Limits {
    pub key: Vec<u8>,
    pub auto_limit: u64,
    pub daily_limit: u64,
}
#[derive(Serialize, SchemaType, Clone)]
pub struct Order {
    pub key: Vec<u8>,
    pub id: u64,
    pub merchant: AccountAddress,
    pub amount: u64,
}
#[derive(Serialize, SchemaType)]
pub struct OrderId {
    pub key: Vec<u8>,
    pub id: u64,
}
#[derive(Serialize)]
pub struct StoredOrder {
    order: Order,
    paid: bool,
}
#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct State<S = StateApi> {
    token: ContractAddress,
    budgets: StateMap<Key, Budget, S>,
    orders: StateMap<(AccountAddress, Vec<u8>, u64), StoredOrder, S>,
}
#[init(contract = "agent_budget", parameter = "ContractAddress")]
fn init(ctx: &InitContext, b: &mut StateBuilder) -> InitResult<State> {
    Ok(State {
        token: ctx.parameter_cursor().get()?,
        budgets: b.new_map(),
        orders: b.new_map(),
    })
}
fn owner(ctx: &ReceiveContext) -> ReceiveResult<AccountAddress> {
    match ctx.sender() {
        Address::Account(a) => Ok(a),
        _ => bail!(),
    }
}
#[receive(
    contract = "agent_budget",
    name = "limits",
    parameter = "Limits",
    mutable
)]
fn limits(ctx: &ReceiveContext, host: &mut Host<State>) -> ReceiveResult<()> {
    let p: Limits = ctx.parameter_cursor().get()?;
    ensure!(
        (p.key.len() == 32 || p.key.len() == 33)
            && p.auto_limit > 0
            && p.daily_limit >= p.auto_limit
    );
    let mut budget = host
        .state_mut()
        .budgets
        .entry((owner(ctx)?, p.key))
        .or_insert(Budget {
            balance: 0,
            auto_limit: 0,
            daily_limit: 0,
            spent: 0,
            day: 0,
        });
    budget.auto_limit = p.auto_limit;
    budget.daily_limit = p.daily_limit;
    Ok(())
}
#[receive(
    contract = "agent_budget",
    name = "fund",
    parameter = "OnReceivingCis2Params<TokenIdUnit,TokenAmountU64>",
    mutable
)]
fn fund(ctx: &ReceiveContext, host: &mut Host<State>) -> ReceiveResult<()> {
    ensure!(ctx.sender() == Address::Contract(host.state().token));
    let p: OnReceivingCis2Params<TokenIdUnit, TokenAmountU64> = ctx.parameter_cursor().get()?;
    let Address::Account(a) = p.from else { bail!() };
    let mut b = host
        .state_mut()
        .budgets
        .get_mut(&(a, p.data.as_ref().to_vec()))
        .ok_or(Reject::default())?;
    b.balance = b.balance.checked_add(p.amount.0).ok_or(Reject::default())?;
    Ok(())
}
fn pay(
    ctx: &ReceiveContext,
    host: &mut Host<State>,
    a: AccountAddress,
    p: &Order,
) -> ReceiveResult<()> {
    let day = ctx.metadata().slot_time().timestamp_millis() / 86_400_000;
    {
        let mut b = host
            .state_mut()
            .budgets
            .get_mut(&(a, p.key.clone()))
            .ok_or(Reject::default())?;
        if b.day != day {
            b.day = day;
            b.spent = 0;
        }
        b.spent = b.spent.checked_add(p.amount).ok_or(Reject::default())?;
        ensure!(b.spent <= b.daily_limit && p.amount <= b.balance);
        b.balance -= p.amount;
    }
    let token = host.state().token;
    let transfer = TransferParams(vec![Transfer {
        token_id: TokenIdUnit(),
        amount: TokenAmountU64(p.amount),
        from: Address::Contract(ctx.self_address()),
        to: Receiver::Account(p.merchant),
        data: AdditionalData::empty(),
    }]);
    host.invoke_contract(
        &token,
        &transfer,
        EntrypointName::new_unchecked("transfer"),
        Amount::zero(),
    )?;
    Ok(())
}
#[receive(
    contract = "agent_budget",
    name = "purchase",
    parameter = "Order",
    mutable
)]
fn purchase(ctx: &ReceiveContext, host: &mut Host<State>) -> ReceiveResult<()> {
    let a = owner(ctx)?;
    let p: Order = ctx.parameter_cursor().get()?;
    let k = (a, p.key.clone(), p.id);
    ensure!(host.state().orders.get(&k).is_none() && p.amount > 0 && p.merchant != a);
    let paid = {
        let b = host
            .state()
            .budgets
            .get(&(a, p.key.clone()))
            .ok_or(Reject::default())?;
        ensure!(p.amount <= b.balance && p.amount <= b.daily_limit);
        p.amount <= b.auto_limit
    };
    if paid {
        pay(ctx, host, a, &p)?;
    }
    let _ = host
        .state_mut()
        .orders
        .insert(k, StoredOrder { order: p, paid });
    Ok(())
}
#[receive(
    contract = "agent_budget",
    name = "approve",
    parameter = "OrderId",
    mutable
)]
fn approve(ctx: &ReceiveContext, host: &mut Host<State>) -> ReceiveResult<()> {
    let a = owner(ctx)?;
    let p: OrderId = ctx.parameter_cursor().get()?;
    let k = (a, p.key, p.id);
    let order = {
        let mut o = host
            .state_mut()
            .orders
            .get_mut(&k)
            .ok_or(Reject::default())?;
        ensure!(!o.paid);
        o.paid = true;
        o.order.clone()
    };
    pay(ctx, host, a, &order)
}
#[receive(
    contract = "agent_budget",
    name = "withdraw",
    parameter = "Vec<u8>",
    mutable
)]
fn withdraw(ctx: &ReceiveContext, host: &mut Host<State>) -> ReceiveResult<()> {
    let a = owner(ctx)?;
    let key = ctx.parameter_cursor().get()?;
    let amount = {
        let mut b = host
            .state_mut()
            .budgets
            .get_mut(&(a, key))
            .ok_or(Reject::default())?;
        let n = b.balance;
        ensure!(n > 0);
        b.balance = 0;
        n
    };
    let token = host.state().token;
    let transfer = TransferParams(vec![Transfer {
        token_id: TokenIdUnit(),
        amount: TokenAmountU64(amount),
        from: Address::Contract(ctx.self_address()),
        to: Receiver::Account(a),
        data: AdditionalData::empty(),
    }]);
    host.invoke_contract(
        &token,
        &transfer,
        EntrypointName::new_unchecked("transfer"),
        Amount::zero(),
    )?;
    Ok(())
}

#[receive(
    contract = "agent_budget",
    name = "view_budget",
    parameter = "Key",
    return_value = "Option<Budget>"
)]
fn view_budget(ctx: &ReceiveContext, host: &Host<State>) -> ReceiveResult<Option<Budget>> {
    let k = ctx.parameter_cursor().get()?;
    Ok(host.state().budgets.get(&k).map(|b| b.clone()))
}
#[receive(
    contract = "agent_budget",
    name = "view_paid",
    parameter = "(AccountAddress,OrderId)",
    return_value = "Option<bool>"
)]
fn view_paid(ctx: &ReceiveContext, host: &Host<State>) -> ReceiveResult<Option<bool>> {
    let k = ctx.parameter_cursor().get()?;
    let (a, p): (AccountAddress, OrderId) = k;
    Ok(host.state().orders.get(&(a, p.key, p.id)).map(|o| o.paid))
}
