export type WalletConnectionMode = 'browser_extension' | 'sponsored_demo_signer';

export interface BrowserWalletConnection {
  connected: boolean;
  accountAddress: string | null;
  mode: WalletConnectionMode;
}

export interface ConcordiumInjectedProvider {
  connect: () => Promise<string | undefined>;
  getMostRecentlySelectedAccount?: () => Promise<string | undefined>;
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

export async function connectBrowserWallet(): Promise<BrowserWalletConnection> {
  if (!hasBrowserWalletExtension() || !window.concordium) {
    return {
      connected: false,
      accountAddress: null,
      mode: 'sponsored_demo_signer',
    };
  }

  try {
    const address = await window.concordium.connect();
    if (typeof address === 'string' && address.trim().length > 0) {
      return {
        connected: true,
        accountAddress: address.trim(),
        mode: 'browser_extension',
      };
    }
  } catch {
    // Fall back to the sponsored demo signer if user dismisses or extension rejects.
  }

  return {
    connected: false,
    accountAddress: null,
    mode: 'sponsored_demo_signer',
  };
}
