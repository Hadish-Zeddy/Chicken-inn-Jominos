import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import App from '../src/App.jsx';

describe('Chicken-in Jominos ordering UI', () => {
  beforeEach(() => { global.fetch = vi.fn().mockRejectedValue(new Error('offline')); });
  it('renders the brand and menu items', () => { render(<App />); expect(screen.getByText(/CHICKEN-IN/i)).toBeInTheDocument(); expect(screen.getByText('Jominos Signature Chicken')).toBeInTheDocument(); });
  it('adds an item to the basket', () => { render(<App />); fireEvent.click(screen.getByRole('button', { name: /Add Jominos Signature Chicken to basket/i })); expect(screen.getByText('1', { selector: '.cart-pill b' })).toBeInTheDocument(); });
});
