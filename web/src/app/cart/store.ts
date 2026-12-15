'use client';
import { useSyncExternalStore } from 'react';

export type BasketLine = { id: string; title: string; price: number; seller: string; quantity: number };
const KEY = 'basket';
const listeners = new Set<() => void>();
let cache: BasketLine[] | null = null;

function read(): BasketLine[] {
  if (cache) return cache;
  try { cache = JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { cache = []; }
  return cache!;
}
function write(lines: BasketLine[]) {
  cache = lines;
  localStorage.setItem(KEY, JSON.stringify(lines));
  listeners.forEach((l) => l());
}

export const basket = {
  add(p: Omit<BasketLine, 'quantity'>) {
    const lines = read();
    const found = lines.find((l) => l.id === p.id);
    write(found ? lines.map((l) => (l.id === p.id ? { ...l, quantity: Math.min(20, l.quantity + 1) } : l)) : [...lines, { ...p, quantity: 1 }]);
  },
  set(id: string, quantity: number) { write(read().map((l) => (l.id === id ? { ...l, quantity } : l)).filter((l) => l.quantity > 0)); },
  clear() { write([]); },
};

const EMPTY: BasketLine[] = [];
export function useBasket(): BasketLine[] {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, read, () => EMPTY);
}
