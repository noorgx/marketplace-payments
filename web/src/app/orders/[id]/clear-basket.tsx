'use client';
import { useEffect } from 'react';
import { basket } from '../../cart/store';

export function ClearBasket() { useEffect(() => basket.clear(), []); return null; }
