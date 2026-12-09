export type WalletConnectionMode = 'browser_extension' | 'local_principal_signer';

export interface BrowserWalletConnection {
  connected: boolean;
  extensionAvailable: boolean;
  accountAddress: string | null;
  mode: WalletConnectionMode;
}

export interface ConcordiumInjectedProvider {
  connect: () => Promise<string | undefined>;
  getMostRecentlySelectedAccount?: () => Promise<string | undefined>;
  signMessage?: (accountAddress: string, message: string | Record<string, unknown>) => Promise<Record<string, Record<string, string>>>;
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

declare global {
  interface Window {
    concordium?: ConcordiumInjectedProvider;
  }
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
    return {
      connected: false,
      extensionAvailable: false,
      accountAddress: null,
      mode: 'local_principal_signer',
    };
  }
  try {
    const recent = await window.concordium.getMostRecentlySelectedAccount?.();
    if (typeof recent === 'string' && recent.trim().length > 0) {
      return {
        connected: true,
        extensionAvailable: true,
        accountAddress: recent.trim(),
        mode: 'browser_extension',
      };
    }
  } catch {
    // Wallet locked or no site permission granted yet.
  }
  return {
    connected: false,
    extensionAvailable: true,
    accountAddress: null,
    mode: 'local_principal_signer',
  };
}

export async function connectBrowserWallet(): Promise<BrowserWalletConnection> {
  if (!hasBrowserWalletExtension() || !window.concordium) {
    return {
      connected: false,
      extensionAvailable: false,
      accountAddress: null,
      mode: 'local_principal_signer',
    };
  }

  try {
    const address = await window.concordium.connect();
    if (typeof address === 'string' && address.trim().length > 0) {
      return {
        connected: true,
        extensionAvailable: true,
        accountAddress: address.trim(),
        mode: 'browser_extension',
      };
    }
  } catch {
    // User dismissed extension prompt.
  }

  return {
    connected: false,
    extensionAvailable: true,
    accountAddress: null,
    mode: 'local_principal_signer',
  };
}

/**
 * Submits a real on-chain RegisterData or UpdateContract transaction through
 * the connected Concordium Browser Wallet extension (`window.concordium.sendTransaction`).
 */
export async function submitBrowserWalletAnchorTx(params: {
  accountAddress: string;
  dataHex: string;
}): Promise<{ submitted: boolean; txHash?: string; error?: string }> {
  if (!hasBrowserWalletExtension() || !window.concordium?.sendTransaction) {
    return {
      submitted: false,
      error: 'Concordium Browser Wallet extension is not installed in this browser.',
    };
  }
  try {
    // AccountTransactionType.RegisterData = 21 in @concordium/web-sdk
    const txHash = await window.concordium.sendTransaction(
      params.accountAddress,
      'RegisterData',
      { data: params.dataHex },
    );
    return { submitted: true, txHash };
  } catch (err) {
    try {
      const txHash = await window.concordium.sendTransaction(
        params.accountAddress,
        21,
        { data: params.dataHex },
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
