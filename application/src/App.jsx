import React, { useEffect, useMemo, useState } from 'react';
const fallbackMenu = [
  { id: 'cj-001', name: 'Jominos Signature Chicken', category: 'Chicken', description: 'Crispy golden chicken, house seasoning and a side.', price: 850, emoji: '🍗', popular: true },
  { id: 'cj-002', name: 'Spicy Fire Wings', category: 'Chicken', description: 'Six wings tossed in our smoky hot sauce.', price: 620, emoji: '🌶️', popular: true },
  { id: 'cj-003', name: 'Classic Pepperoni Pizza', category: 'Pizza', description: 'Mozzarella, pepperoni and rich tomato sauce.', price: 1150, emoji: '🍕', popular: true },
  { id: 'cj-004', name: 'BBQ Chicken Pizza', category: 'Pizza', description: 'Grilled chicken, BBQ glaze and red onions.', price: 1350, emoji: '🍕' },
  { id: 'cj-005', name: 'Loaded Jominos Fries', category: 'Sides', description: 'Seasoned fries with cheese and house sauce.', price: 480, emoji: '🍟' },
  { id: 'cj-006', name: 'Vanilla Milkshake', category: 'Drinks', description: 'Creamy vanilla shake, served chilled.', price: 350, emoji: '🥤' }
];
const money = n => new Intl.NumberFormat('en-KE', { style: 'currency', currency: 'KES', maximumFractionDigits: 0 }).format(n);
export default function App() {
  const [menu, setMenu] = useState(fallbackMenu), [category, setCategory] = useState('All'), [cart, setCart] = useState({}), [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [customer, setCustomer] = useState({ name: '', phone: '', address: '' });
  useEffect(() => { fetch('/api/menu').then(r => r.ok ? r.json() : Promise.reject()).then(d => setMenu(d.items)).catch(() => {}); }, []);
  const categories = ['All', ...new Set(menu.map(x => x.category))];
  const items = menu.filter(x => category === 'All' || x.category === category);
  const count = Object.values(cart).reduce((a, b) => a + b, 0);
  const total = useMemo(() => menu.reduce((sum, x) => sum + x.price * (cart[x.id] || 0), 0), [cart, menu]);
  const add = id => setCart(c => ({ ...c, [id]: (c[id] || 0) + 1 }));
  const change = (id, delta) => setCart(c => { const n = (c[id] || 0) + delta; const next = { ...c }; if (n <= 0) delete next[id]; else next[id] = n; return next; });
  async function checkout(e) {
    e.preventDefault(); setMessage('');
    if (!count) return setMessage('Add at least one item to your basket.');
    setBusy(true);
    try {
      const response = await fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customer, items: Object.entries(cart).map(([menuItemId, quantity]) => ({ menuItemId, quantity })), paymentMethod: 'cash_on_delivery' }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Unable to place order.');
      setMessage(`Order ${data.order.orderNumber} received! We will contact you to confirm delivery.`); setCart({}); setCustomer({ name: '', phone: '', address: '' });
    } catch (err) { setMessage(err.message || 'Order service is unavailable. Please try again.'); }
    finally { setBusy(false); }
  }
  return <><header className="top"><a className="brand" href="#home"><span className="brand-mark">CJ</span><span>CHICKEN-IN <b>JOMINOS</b><small>GOOD FOOD. GOOD MOOD.</small></span></a><a className="cart-pill" href="#checkout">🛒 Basket <b>{count}</b></a></header>
    <main id="home"><section className="hero"><div><p className="eyebrow">FRESHLY MADE · BIG FLAVOUR</p><h1>Your cravings.<br/><em>Our kitchen.</em></h1><p className="hero-copy">Chicken, pizza and feel-good favourites, made fresh and delivered to your door.</p><a className="primary" href="#menu">Explore the menu <span>→</span></a></div><div className="hero-art" aria-label="Illustration of chicken meal">🍗<span>🔥</span></div></section>
      <section className="menu-section" id="menu"><div className="section-heading"><div><p className="eyebrow">MADE TO MAKE YOU SMILE</p><h2>What sounds good?</h2></div><span className="fresh-tag">✦ Freshly prepared</span></div><nav className="filters">{categories.map(c => <button className={category === c ? 'filter active' : 'filter'} key={c} onClick={() => setCategory(c)}>{c}</button>)}</nav><div className="menu-grid">{items.map(item => <article className="food-card" key={item.id}><div className="food-art">{item.emoji}{item.popular && <span className="popular">POPULAR</span>}</div><div className="food-info"><p className="food-category">{item.category}</p><h3>{item.name}</h3><p className="food-desc">{item.description}</p><div className="food-bottom"><b>{money(item.price)}</b><button className="add" onClick={() => add(item.id)} aria-label={`Add ${item.name} to basket`}>+</button></div></div></article>)}</div></section>
      <section className="checkout" id="checkout"><div><p className="eyebrow">READY WHEN YOU ARE</p><h2>Your basket</h2><p className="checkout-copy">Review your picks and tell us where to bring the good stuff.</p><div className="basket-lines">{count === 0 ? <p className="empty">Your basket is waiting for something delicious.</p> : menu.filter(x => cart[x.id]).map(x => <div className="basket-line" key={x.id}><span>{x.name}<small>{money(x.price)} each</small></span><div className="quantity"><button onClick={() => change(x.id, -1)} aria-label={`Remove one ${x.name}`}>−</button><b>{cart[x.id]}</b><button onClick={() => change(x.id, 1)} aria-label={`Add one ${x.name}`}>+</button></div><strong>{money(x.price * cart[x.id])}</strong></div>)}</div><div className="total"><span>Total</span><b>{money(total)}</b></div></div><form className="order-form" onSubmit={checkout}><h3>Delivery details</h3><label>Full name<input required minLength="2" maxLength="100" value={customer.name} onChange={e => setCustomer({ ...customer, name: e.target.value })} placeholder="Your name" /></label><label>Phone number<input required pattern="[+0-9 ()-]{9,20}" value={customer.phone} onChange={e => setCustomer({ ...customer, phone: e.target.value })} placeholder="07xx xxx xxx" /></label><label>Delivery address<textarea required minLength="8" maxLength="500" value={customer.address} onChange={e => setCustomer({ ...customer, address: e.target.value })} placeholder="Estate, street, building and directions" /></label><div className="payment-note">💵 Cash on delivery · Payment integration can be enabled separately.</div><button className="submit" disabled={busy || count === 0}>{busy ? 'Placing order…' : `Place order · ${money(total)}`}</button>{message && <p className="notice" role="status">{message}</p>}</form></section>
    </main><footer><a className="brand footer-brand" href="#home"><span className="brand-mark">CJ</span><span>CHICKEN-IN <b>JOMINOS</b><small>GOOD FOOD. GOOD MOOD.</small></span></a><p>© {new Date().getFullYear()} Chicken-in Jominos. Made with appetite.</p></footer></>;
}

