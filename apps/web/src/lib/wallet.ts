import { useSyncExternalStore } from 'react';

export type WalletConnectionMode = 'browser_extension' | 'local_principal_signer';

export interface BrowserWalletConnection {
  connected: boolean;
  extensionAvailable: boolean;
  accountAddress: string | null;
  mode: WalletConnectionMode;
}

export interface BrowserWalletTxRequest {
  readonly type: 'RegisterData' | 'Update';
  readonly payload: Record<string, unknown>;
}

export interface ConcordiumInjectedProvider {
  getSelectedChain?: () => Promise<string | undefined>;
  connect: () => Promise<string | undefined>;
  getMostRecentlySelectedAccount?: () => Promise<string | undefined>;
  signMessage?: (
    accountAddress: string,
    message: string | Record<string, unknown>,
  ) => Promise<Record<string, Record<string, string>>>;
  sendTransaction?: (
    accountAddress: string,
    type: string | number,
    payload: Record<string, unknown>,
    parameters?: Record<string, unknown>,
    schema?: string,
  ) => Promise<string>;
  on?: (eventName: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (eventName: string, listener: (...args: unknown[]) => void) => void;
}

export async function signWalletMessage(accountAddress: string, message: string) {
  const wallet = window.concordium;
  if (!wallet?.signMessage) throw new Error('The Concordium wallet cannot sign the sign-in challenge.');
  return wallet.signMessage(accountAddress, message);
}

declare global {
  interface Window {
    concordium?: ConcordiumInjectedProvider;
  }
}

const WALLET_STORAGE_KEY = 'clearance.wallet.address';
const listeners = new Set<() => void>();
let providerListenersBound = false;

function readInitialWalletState(): BrowserWalletConnection {
  const ext = hasBrowserWalletExtension();
  try {
    const saved =
      typeof window !== 'undefined' ? window.sessionStorage.getItem(WALLET_STORAGE_KEY) : null;
    if (ext && saved && saved.trim().length > 0) {
      return {
        connected: true,
        extensionAvailable: true,
        accountAddress: saved.trim(),
        mode: 'browser_extension',
      };
    }
  } catch {
    // Ignore storage restrictions.
  }
  return {
    connected: false,
    extensionAvailable: ext,
    accountAddress: null,
    mode: 'local_principal_signer',
  };
}

let walletState: BrowserWalletConnection = {
  connected: false,
  extensionAvailable: false,
  accountAddress: null,
  mode: 'local_principal_signer',
};

function ensureInitialized() {
  if (typeof window === 'undefined') return;
  const ext = hasBrowserWalletExtension();
  if (walletState.extensionAvailable !== ext && !walletState.connected) {
    walletState = readInitialWalletState();
  }
  if (ext && !providerListenersBound && window.concordium?.on) {
    providerListenersBound = true;
    window.concordium.on('accountChanged', (nextAccount: unknown) => {
      if (typeof nextAccount === 'string' && nextAccount.trim().length > 0) {
        updateWalletState({
          connected: true,
          extensionAvailable: true,
          accountAddress: nextAccount.trim(),
          mode: 'browser_extension',
        });
      }
    });
    window.concordium.on('accountDisconnected', () => {
      updateWalletState({
        connected: false,
        extensionAvailable: hasBrowserWalletExtension(),
        accountAddress: null,
        mode: 'local_principal_signer',
      });
    });
  }
}

function updateWalletState(next: BrowserWalletConnection) {
  walletState = next;
  try {
    if (typeof window !== 'undefined') {
      if (next.connected && next.accountAddress) {
        window.sessionStorage.setItem(WALLET_STORAGE_KEY, next.accountAddress);
      } else {
        window.sessionStorage.removeItem(WALLET_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage restrictions.
  }
  for (const fn of listeners) {
    fn();
  }
}

export function subscribeWallet(listener: () => void): () => void {
  ensureInitialized();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWalletSnapshot(): BrowserWalletConnection {
  ensureInitialized();
  return walletState;
}

export function useConcordiumWallet(): BrowserWalletConnection {
  return useSyncExternalStore(subscribeWallet, getWalletSnapshot, () => walletState);
}

export function hasBrowserWalletExtension(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.concordium !== 'undefined' &&
    typeof window.concordium.connect === 'function'
  );
}

export async function detectExistingWalletSession(): Promise<BrowserWalletConnection> {
  if (!hasBrowserWalletExtension() || !window.concordium) {
    const disconnected: BrowserWalletConnection = {
      connected: false,
      extensionAvailable: false,
      accountAddress: null,
      mode: 'local_principal_signer',
    };
    updateWalletState(disconnected);
    return disconnected;
  }
  try {
    const recent = await window.concordium.getMostRecentlySelectedAccount?.();
    if (typeof recent === 'string' && recent.trim().length > 0) {
      const next: BrowserWalletConnection = {
        connected: true,
        extensionAvailable: true,
        accountAddress: recent.trim(),
        mode: 'browser_extension',
      };
      updateWalletState(next);
      return next;
    }
  } catch {
    // Wallet locked or no site permission granted yet.
  }
  const idle: BrowserWalletConnection = {
    connected: false,
    extensionAvailable: true,
    accountAddress: null,
    mode: 'local_principal_signer',
  };
  updateWalletState(idle);
  return idle;
}

export async function connectBrowserWallet(): Promise<BrowserWalletConnection> {
  ensureInitialized();
  if (!hasBrowserWalletExtension() || !window.concordium) {
    const missing: BrowserWalletConnection = {
      connected: false,
      extensionAvailable: false,
      accountAddress: null,
      mode: 'local_principal_signer',
    };
    updateWalletState(missing);
    return missing;
  }

  try {
    const address = await window.concordium.connect();
    if (typeof address === 'string' && address.trim().length > 0) {
      const connected: BrowserWalletConnection = {
        connected: true,
        extensionAvailable: true,
        accountAddress: address.trim(),
        mode: 'browser_extension',
      };
      updateWalletState(connected);
      return connected;
    }
  } catch {
    // User dismissed extension prompt.
  }

  const dismissed: BrowserWalletConnection = {
    connected: false,
    extensionAvailable: true,
    accountAddress: null,
    mode: 'local_principal_signer',
  };
  updateWalletState(dismissed);
  return dismissed;
}

/**
 * Submits a real on-chain RegisterData (type 21) or UpdateContract (type 2) transaction
 * through the connected Concordium Browser Wallet extension (`window.concordium.sendTransaction`).
 */
export async function submitBrowserWalletTransaction(params: {
  accountAddress: string;
  request: BrowserWalletTxRequest;
}): Promise<{ submitted: boolean; txHash?: string; error?: string }> {
  if (!hasBrowserWalletExtension() || !window.concordium?.sendTransaction) {
    return {
      submitted: false,
      error: 'Concordium Browser Wallet extension is not installed in this browser.',
    };
  }

  // AccountTransactionType.Update = 2, AccountTransactionType.RegisterData = 21 in @concordium/web-sdk
  const numericFallback = params.request.type === 'Update' ? 2 : 21;

  try {
    const txHash = await window.concordium.sendTransaction(
      params.accountAddress,
      params.request.type,
      params.request.payload,
    );
    return { submitted: true, txHash };
  } catch (err) {
    try {
      const txHash = await window.concordium.sendTransaction(
        params.accountAddress,
        numericFallback,
        params.request.payload,
      );
      return { submitted: true, txHash };
    } catch (inner) {
      return {
        submitted: false,
        error:
          inner instanceof Error
            ? inner.message
            : err instanceof Error
              ? err.message
              : 'Wallet rejected transaction',
      };
    }
  }
}

export async function submitBrowserWalletAnchorTx(params: {
  accountAddress: string;
  dataHex: string;
}): Promise<{ submitted: boolean; txHash?: string; error?: string }> {
  return submitBrowserWalletTransaction({
    accountAddress: params.accountAddress,
    request: {
      type: 'RegisterData',
      payload: { data: params.dataHex },
    },
  });
}

export async function submitTeurqWalletMint(params: {
  accountAddress: string;
  contractIndex: string;
  receiveName: string;
  amountMinor: string;
  maxEnergy: string;
  schema: string;
}): Promise<string> {
  const wallet = window.concordium;
  if (!wallet?.sendTransaction) throw new Error('Open Clearance in Chrome with the Concordium Testnet wallet.');
  const { AccountTransactionType, CcdAmount, ContractAddress, Energy, ReceiveName } =
    await import('@concordium/web-sdk');
  return wallet.sendTransaction(
    params.accountAddress,
    AccountTransactionType.Update,
    {
      amount: CcdAmount.fromMicroCcd(0n),
      address: ContractAddress.create(BigInt(params.contractIndex), 0n),
      receiveName: ReceiveName.fromString(params.receiveName),
      maxContractExecutionEnergy: Energy.create(BigInt(params.maxEnergy)),
    },
    { amount: Number(params.amountMinor) },
    params.schema,
  );
}
