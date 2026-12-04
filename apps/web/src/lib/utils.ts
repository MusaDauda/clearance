import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatEurMinor(minor: number, currency = 'tEURQ'): string {
  const eur = minor / 1_000_000;
  const formatted = eur.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `€${formatted} ${currency}`;
}

export function shortHash(value: string, head = 10, tail = 6): string {
  if (value.length <= head + tail + 2) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}
