import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.78.0';

const client = createClient(
  'https://xmticmudzljzjeoozege.supabase.co',
  'sb_publishable_hCM4D7RBtM9eGPK5PKjdbQ_AgkshG5u',
);
const buy = document.querySelector('#buy');
const status = document.querySelector('#status');
const downloadStatus = document.querySelector('#download-status');
const params = new URLSearchParams(location.search);
const pendingSession = params.get('checkout') === 'complete' ? params.get('session_id') : null;
const invoke = async action => {
  const { data, error } = await client.functions.invoke('homeowner-checkout', { body: { action } });
  if (error) throw error;
  return data;
};

let pdfAssets;
async function downloadCard(code, card, order) {
  if (!/^[A-F0-9]{32}$/.test(code)) throw new Error('Invalid gift code');
  pdfAssets ??= Promise.all([
    import('https://esm.sh/pdf-lib@1.17.1'),
    fetch(new URL('./assets/gift-card-template.png', import.meta.url)).then(response => {
      if (!response.ok) throw new Error('Gift card template unavailable');
      return response.arrayBuffer();
    }),
  ]).catch(error => { pdfAssets = undefined; throw error; });
  const [{ PDFDocument, StandardFonts, rgb }, template] = await pdfAssets;
  const pdf = await PDFDocument.create();
  pdf.setTitle('Every Bit of Home Gift Card');
  const page = pdf.addPage([432, 288]);
  const art = await pdf.embedPng(template);
  const font = await pdf.embedFont(StandardFonts.CourierBold);
  const footerFont = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawImage(art, { x: 0, y: 0, width: 432, height: 288 });
  page.drawText(code, { x: 44, y: 53, size: 12.7, font, color: rgb(1, .95, .87) });
  page.drawText('One gift license · Single use', { x: 35, y: 18, size: 7, font: footerFont, color: rgb(.85, .79, .69) });
  const url = URL.createObjectURL(new Blob([await pdf.save()], { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `Every_Bit_of_Home_Gift_${order.slice(-8)}_${card}.pdf`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function showOrders(orders) {
  const container = document.querySelector('#order-list');
  const groups = orders.map(order => {
    const group = document.createElement('div');
    const label = document.createElement('h3');
    label.textContent = `Purchased ${new Date(order.issued_at).toLocaleDateString()}`;
    const list = document.createElement('ul');
    order.gift_codes.forEach((code, index) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `Download gift card ${index + 1} · PDF`;
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await downloadCard(code, index + 1, order.checkout_session_id);
          downloadStatus.textContent = 'Your PDF download started.';
        } catch {
          downloadStatus.textContent = 'That card could not be downloaded. Try again or contact support.';
        } finally {
          button.disabled = false;
        }
      });
      item.append(button);
      list.append(item);
    });
    group.append(label, list);
    return group;
  });
  container.replaceChildren(...groups);
  document.querySelector('#orders').hidden = !orders.length;
}

async function loadOrders() {
  const { orders } = await invoke('gift-pack-orders');
  showOrders(orders);
  return orders;
}

async function start() {
  const { data: { session }, error } = await client.auth.getSession();
  if (error) throw error;
  if (!session) {
    status.textContent = 'Sign in with the account that should receive the gift cards.';
    document.querySelector('#account').hidden = false;
    return;
  }
  buy.hidden = Boolean(pendingSession);
  status.textContent = pendingSession
    ? 'Waiting for Stripe to confirm your payment…'
    : params.get('checkout') === 'canceled' ? 'Checkout was canceled. You can try again.' : 'Your cards will be available here after Stripe confirms payment.';
  for (let attempt = 0; attempt < (pendingSession ? 12 : 1); attempt++) {
    const orders = await loadOrders();
    if (!pendingSession) return;
    if (orders.some(order => order.checkout_session_id === pendingSession)) {
      status.textContent = 'Payment confirmed. Download your three gift cards below.';
      buy.hidden = false;
      history.replaceState(null, '', location.pathname);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  status.textContent = 'We’re still waiting for payment confirmation. Refresh this page shortly or contact support.';
}
buy.addEventListener('click', async () => {
  buy.disabled = true;
  status.textContent = 'Opening Stripe…';
  try {
    const { url } = await invoke('gift-pack-checkout');
    const checkout = new URL(url);
    if (checkout.origin !== 'https://checkout.stripe.com') throw new Error('Unexpected checkout URL');
    location.assign(checkout);
  } catch {
    status.textContent = 'Checkout could not start. Please try again or contact support.';
    buy.disabled = false;
  }
});
start().catch(() => { status.textContent = 'Unable to load your account. Refresh or sign in again.'; });
