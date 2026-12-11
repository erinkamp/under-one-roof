import Stripe from "npm:stripe@18.5.0";
import { createClient } from "npm:@supabase/supabase-js@2.78.0";

const key = Deno.env.get("STRIPE_LIVE_SECRET_KEY") ?? "";
const webhookSecret = Deno.env.get("STRIPE_LIVE_WEBHOOK_SECRET") ?? "";
const pilotUserId = Deno.env.get("HOMEOWNER_CHECKOUT_PILOT_USER_ID") ?? "";
const checkoutOpen = Deno.env.get("HOMEOWNER_CHECKOUT_OPEN") === "true";
const priceId = "price_1UlEMOJmdbTwyb55ocg4KEXQ";
const stagingOrigin = "https://every-bit-of-home.pages.dev";
const appOrigin = "https://everybitofhome.com";
const amount = 699;
const giftPackAmount = 1699;
const launchPromotion = "LAUNCH20";
// The offer runs through January 15 in Central Standard Time.
const launchPromotionEnds = Date.parse("2027-01-16T06:00:00Z");

function matchesPurchaseAmount(session: Stripe.Checkout.Session, amountInCents: number) {
  if (session.amount_total === amountInCents) return true;
  const discount = Math.round(amountInCents * 0.20);
  return session.metadata?.promotion === launchPromotion &&
    session.amount_subtotal === amountInCents &&
    session.total_details?.amount_discount === discount &&
    session.amount_total === amountInCents - discount;
}
const giftPackPurpose = "realtor-gift-pack";
const giftPackOpen = Deno.env.get("REALTOR_GIFT_PACK_OPEN") === "true";
const headers = {
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "Vary": "Origin",
};

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  const trustedOrigin = origin === appOrigin || origin === stagingOrigin;
  const cors = trustedOrigin ? { ...headers, "Access-Control-Allow-Origin": origin } : headers;
  const reply = (body: object, status = 200) => Response.json(body, { status, headers: cors });
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  if ((!key.startsWith("sk_live_") && !key.startsWith("rk_live_")) || !webhookSecret) {
    return reply({ error: "Checkout is unavailable" }, 503);
  }

  const stripe = new Stripe(key, { httpClient: Stripe.createFetchHttpClient() });
  const db = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  try {
    if (new URL(request.url).pathname.endsWith("/webhook")) {
      const signature = request.headers.get("stripe-signature");
      if (!signature) return reply({ error: "Missing signature" }, 400);
      let event: Stripe.Event;
      try {
        event = await stripe.webhooks.constructEventAsync(
          await request.text(), signature, webhookSecret, undefined,
          Stripe.createSubtleCryptoProvider(),
        );
      } catch {
        return reply({ error: "Invalid signature" }, 400);
      }

      if (!event.livemode || event.type !== "checkout.session.completed") {
        return reply({ received: true });
      }

      const session = event.data.object;
      const accountId = session.client_reference_id;
      if (!session.livemode || session.mode !== "payment" ||
        session.payment_status !== "paid" || session.currency !== "usd" || !accountId) {
        return reply({ received: true });
      }

      const purchase = session.metadata?.purpose;
      const homeowner = purchase === "homeowner-checkout" &&
        matchesPurchaseAmount(session, amount) && session.metadata?.price_id === priceId;
      const giftPack = purchase === giftPackPurpose && matchesPurchaseAmount(session, giftPackAmount);
      if (!homeowner && !giftPack) return reply({ received: true });

      const { error } = await db.rpc(giftPack ? "fulfill_portfolio_gift_pack" : "fulfill_homeowner_checkout", {
        checkout_session_id: session.id,
        account_id: accountId,
      });
      if (error) throw error;
      return reply({ received: true });
    }

    if (!trustedOrigin) return reply({ error: "Unknown checkout origin" }, 403);
    const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return reply({ error: "Sign in to continue" }, 401);
    const { data: { user }, error: authError } = await db.auth.getUser(token);
    if (authError || !user) return reply({ error: "Sign in to continue" }, 401);
    if (!user.email_confirmed_at || !user.email) {
      return reply({ error: "Confirm your email to continue" }, 403);
    }
    const payload = await request.json().catch(() => ({}));
    if (payload?.action === "gift-pack-orders") {
      const { data, error } = await db.from("portfolio_gift_pack_orders")
        .select("checkout_session_id, issued_at, gift_codes").eq("buyer_id", user.id)
        .order("issued_at", { ascending: false });
      if (error) throw error;
      return reply({ orders: data });
    }

    const launchPromotionActive = Date.now() < launchPromotionEnds;
    const promotionOptions = launchPromotionActive ? { allow_promotion_codes: true } : {};
    const promotionMetadata = launchPromotionActive ? { promotion: launchPromotion } : {};

    if (payload?.action === "gift-pack-checkout") {
      if (!giftPackOpen && user.id !== pilotUserId) return reply({ error: "Gift pack checkout is not open yet" }, 403);
      const session = await stripe.checkout.sessions.create({
        ...promotionOptions,
        mode: "payment",
        payment_method_types: ["card"],
        client_reference_id: user.id,
        customer_email: user.email,
        metadata: { purpose: giftPackPurpose, ...promotionMetadata },
        line_items: [{
          price_data: {
            currency: "usd",
            unit_amount: giftPackAmount,
            product_data: { name: "Every Bit of Home REALTOR® gift pack — 3 licenses" },
          },
          quantity: 1,
        }],
        success_url: origin + "/gift-packs.html?checkout=complete&session_id={CHECKOUT_SESSION_ID}",
        cancel_url: origin + "/gift-packs.html?checkout=canceled",
      });
      if (!session.url) throw new Error("Stripe did not return a checkout URL");
      return reply({ url: session.url });
    }

    if (!checkoutOpen && user.id !== pilotUserId) {
      return reply({ error: "Checkout is not open yet" }, 403);
    }

    const { data: entitlement, error } = await db.from("portfolio_entitlements")
      .select("user_id").eq("user_id", user.id).maybeSingle();
    if (error) throw error;
    if (entitlement) return reply({ error: "This account already has access" }, 409);

    const session = await stripe.checkout.sessions.create({
      ...promotionOptions,
      mode: "payment",
      payment_method_types: ["card"],
      client_reference_id: user.id,
      customer_email: user.email,
      metadata: { purpose: "homeowner-checkout", price_id: priceId, ...promotionMetadata },
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: origin + "/homeowner-checkout.html?checkout=complete",
      cancel_url: origin + "/homeowner-checkout.html?checkout=canceled",
    });

    if (!session.url) throw new Error("Stripe did not return a checkout URL");
    return reply({ url: session.url });
  } catch (error) {
    console.error("Homeowner checkout failed", error instanceof Error ? error.name : "Unknown error");
    return reply({ error: "Checkout could not be processed" }, 500);
  }
});
