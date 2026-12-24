'use client';

import { getCategoryPlaceholder, isSupabaseImageUrl } from '@/lib/utils';
import { FormEvent, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';


import AddressForm from '@/components/account/AddressForm';
import { useAuth } from '@/hooks/useAuth';
import { createAddress, fetchAddresses, type AddressInput } from '@/lib/addresses';
import {
  addressToShippingSnapshot,
  createOrder,
  type CreateOrderResult,
  type CreateOrderShippingAddress,
} from '@/lib/orders';
import {
  createRazorpayOrderForInternalOrder,
  loadRazorpayScript,
  openRazorpayCheckout,
  verifyRazorpayPayment,
} from '@/lib/payments';
import { formatPrice } from '@/lib/utils';
import { useCartStore } from '@/store/cart-store';

import type { CartItem, Product } from '@/types';
import type { DbAddress } from '@/types/database';


const subscribeToHydration = () => () => {};

type BuyNowSessionItem = {
  product: Product;
  size: string;
  color: string;
  quantity: number;
  /** Resolved variant price (`price_override ?? product.price`) snapshotted
   *  by `handleBuyNow` in ProductInfo.tsx at the moment Buy Now was
   *  clicked. Authoritative for display — never re-derive from
   *  `product.price` here, or a variant's `price_override` gets lost. */
  unitPrice: number;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Where the customer currently is in the checkout → payment pipeline. */
type PaymentPhase =
  | 'form' // editing contact/address, nothing submitted yet
  | 'creating_order' // internal create_order RPC in flight
  | 'creating_payment' // Razorpay order creation / Checkout.js load in flight
  | 'awaiting_payment' // Checkout.js modal is open, waiting on the customer
  | 'verifying' // Checkout.js succeeded, /verify RPC round-trip in flight
  | 'payment_dismissed'; // customer closed the modal without paying — can retry

function useHasHydrated() {
  return useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false
  );
}

function getBuyNowSnapshot() {
  if (typeof window === 'undefined') return '';

  const searchParams = new URLSearchParams(window.location.search);
  if (searchParams.get('mode') !== 'buy-now') return '';

  return sessionStorage.getItem('eifa-buy-now') ?? 'null';
}

function parseBuyNowItem(snapshot: string): CartItem | null {
  if (!snapshot || snapshot === 'null') return null;

  try {
    const parsed = JSON.parse(snapshot) as Partial<BuyNowSessionItem>;

    if (
      !parsed.product ||
      !parsed.size ||
      !parsed.color ||
      typeof parsed.quantity !== 'number' ||
      typeof parsed.unitPrice !== 'number'
    ) {
      return null;
    }

    return {
      product: parsed.product,
      selectedSize: parsed.size,
      selectedColor: parsed.color,
      quantity: parsed.quantity,
      unitPrice: parsed.unitPrice,
    };
  } catch {
    console.error('Failed to parse buy now item');
    return null;
  }
}

function getProductImage(product: Product) {
  const image = product.images?.[0];

  if (!image || image.includes('picsum.photos')) {
    return getCategoryPlaceholder(product.category);
  }

  return image;
}

export default function CheckoutPage() {
  const router = useRouter();
  const hasHydrated = useHasHydrated();
  const { user, sessionUser, ensureGuestSession, isLoading: isAuthLoading } = useAuth();

  // ── Contact ──
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const emailPrefilled = useRef(false);

  // ── Saved addresses ──
  const [addresses, setAddresses] = useState<DbAddress[]>([]);
  const [isLoadingAddresses, setIsLoadingAddresses] = useState(false);
  const [addressesError, setAddressesError] = useState<string | null>(null);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [isAddingAddress, setIsAddingAddress] = useState(false);
  // Guest checkout: the address lives only in this page's state and in
  // the order's shipping snapshot — nothing is saved to an account.
  const [guestAddress, setGuestAddress] = useState<AddressInput | null>(null);
  const [isSavingAddress, setIsSavingAddress] = useState(false);
  const [addressFormError, setAddressFormError] = useState<string | null>(null);

  // ── Order + payment submission ──
  // `placedOrder` is set the moment the internal `create_order` RPC
  // succeeds and is never cleared on retry — re-submitting after a
  // dismissed/failed payment must reuse this same order (and, in turn,
  // the same Razorpay order, since the create-order API route is
  // idempotent) rather than place a second order for one cart.
  const [placedOrder, setPlacedOrder] = useState<CreateOrderResult | null>(null);
  const [paymentPhase, setPaymentPhase] = useState<PaymentPhase>('form');
  const [orderError, setOrderError] = useState<string | null>(null);
  const submissionInFlight = useRef(false);

  const buyNowSnapshot = useSyncExternalStore(
    subscribeToHydration,
    getBuyNowSnapshot,
    () => ''
  );
  const isBuyNowMode = buyNowSnapshot.length > 0;
  const buyNowItem = useMemo(
    () => parseBuyNowItem(buyNowSnapshot),
    [buyNowSnapshot]
  );

  // Global Cart State
  const cartItems = useCartStore((state) => state.items);
  const cartSubtotal = useCartStore((state) => state.getTotal());
  const clearCart = useCartStore((state) => state.clearCart);

  // Determine which items and subtotal to display
  const displayItems = isBuyNowMode && buyNowItem ? [buyNowItem] : cartItems;
  const displaySubtotal = isBuyNowMode && buyNowItem
    ? buyNowItem.unitPrice * buyNowItem.quantity
    : cartSubtotal;

  const itemCount = displayItems.reduce((sum, item) => sum + item.quantity, 0);

  // There is no delivery or shipping charge on any order.
  const shippingCharge = placedOrder?.shipping_fee ?? 0;

  const total = placedOrder?.total ?? displaySubtotal + shippingCharge;

  const isPlacingOrder =
    paymentPhase === 'creating_order' ||
    paymentPhase === 'creating_payment' ||
    paymentPhase === 'awaiting_payment' ||
    paymentPhase === 'verifying';

  // Once an internal order exists, contact/address details are locked —
  // changing them now wouldn't change the order that's already been
  // created and (possibly) already has a Razorpay order pointed at it.
  const isFormLocked = placedOrder !== null;

  useEffect(() => {
    if (user?.email && !emailPrefilled.current) {
      emailPrefilled.current = true;
      setEmail(user.email);
    }
  }, [user]);

  useEffect(() => {
    if (isAuthLoading || !user) return;

    let cancelled = false;

    (async () => {
      setIsLoadingAddresses(true);
      setAddressesError(null);

      const { data, error } = await fetchAddresses(user.id);

      if (cancelled) return;

      if (error) {
        setAddressesError('We could not load your saved addresses.');
      } else {
        setAddresses(data);
        const defaultAddress = data.find((a) => a.is_default) ?? data[0];
        setSelectedAddressId(defaultAddress ? defaultAddress.id : null);
        setIsAddingAddress(data.length === 0);
      }

      setIsLoadingAddresses(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [user, isAuthLoading]);

  const handleSaveAddress = async (input: AddressInput) => {
    if (!user) {
      setGuestAddress(input);
      setIsAddingAddress(false);
      return;
    }

    setIsSavingAddress(true);
    setAddressFormError(null);

    const { data, error } = await createAddress(user.id, input);

    setIsSavingAddress(false);

    if (error || !data) {
      setAddressFormError('We could not save this address. Please try again.');
      return;
    }

    setAddresses((prev) => {
      const next = data.is_default ? prev.map((a) => ({ ...a, is_default: false })) : prev;
      return [data, ...next];
    });
    setSelectedAddressId(data.id);
    setIsAddingAddress(false);
  };

  const selectedAddress = addresses.find((a) => a.id === selectedAddressId) ?? null;

  // The address actually used for the order: a saved one for signed-in
  // customers, the typed one for guests.
  const shippingSnapshot: CreateOrderShippingAddress | null = user
    ? selectedAddress
      ? addressToShippingSnapshot(selectedAddress)
      : null
    : guestAddress
      ? {
          full_name: guestAddress.full_name.trim(),
          phone: guestAddress.phone,
          address_line1: guestAddress.address_line1.trim(),
          address_line2: guestAddress.address_line2?.trim() || null,
          city: guestAddress.city.trim(),
          state: guestAddress.state.trim(),
          pincode: guestAddress.pincode.trim(),
        }
      : null;
  // Guests have no saved addresses: show the form until they've entered one.
  const showAddressForm = isAddingAddress || (!user && !guestAddress);
  const shippingAddressId = user ? (selectedAddress?.id ?? null) : null;

  /**
   * Creates (or, on retry, re-fetches) the Razorpay order for an
   * already-created internal order, loads Checkout.js, and opens the
   * payment modal. Never creates a second internal order — callers
   * always pass an existing `placedOrder`.
   */
  const startPayment = async (order: CreateOrderResult, contactEmail: string, contactPhone: string, contactName: string) => {
    setPaymentPhase('creating_payment');
    setOrderError(null);

    const scriptLoaded = await loadRazorpayScript();
    if (!scriptLoaded) {
      setOrderError('Could not load the payment gateway. Please check your connection and try again.');
      setPaymentPhase('payment_dismissed');
      return;
    }

    const { data: razorpayOrder, error: razorpayError } = await createRazorpayOrderForInternalOrder(order.id);

    if (razorpayError || !razorpayOrder) {
      setOrderError(
        razorpayError?.message ??
          'Could not prepare payment right now. Check your order status before retrying.'
      );
      setPaymentPhase('payment_dismissed');
      return;
    }

    setPaymentPhase('awaiting_payment');

    const opened = openRazorpayCheckout({
      razorpayOrderId: razorpayOrder.razorpayOrderId,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
      orderNumber: razorpayOrder.orderNumber,
      customerName: contactName,
      customerEmail: contactEmail,
      customerPhone: contactPhone,
      onSuccess: async (response) => {
        setPaymentPhase('verifying');

        const { data: verified, error: verifyError } = await verifyRazorpayPayment({
          orderId: order.id,
          razorpay_order_id: response.razorpay_order_id,
          razorpay_payment_id: response.razorpay_payment_id,
          razorpay_signature: response.razorpay_signature,
        });

        if (verifyError || !verified) {
          // Payment may still settle via the webhook even though this
          // fast-path verification failed — send the customer to the
          // order confirmation page rather than trapping them here;
          // that page (Phase 5) surfaces pending/failed state and its
          // own retry action.
          router.push(`/order-confirmation/${order.id}`);
          return;
        }

        if (isBuyNowMode) {
          sessionStorage.removeItem('eifa-buy-now');
        } else {
          clearCart();
        }

        router.push(`/order-confirmation/${order.id}`);
      },
      onDismiss: () => {
        // Customer closed the modal without paying. The internal order
        // already exists (payment_status stays 'pending') — keep
        // `placedOrder` set so "Retry Payment" reuses it instead of
        // creating a duplicate order.
        setOrderError('Payment was not completed. You can retry whenever you\'re ready.');
        setPaymentPhase('payment_dismissed');
      },
    });

    if (!opened) {
      setOrderError('Could not open the payment window. Please try again.');
      setPaymentPhase('payment_dismissed');
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    // Guards against double-submits from rapid double-clicks/taps,
    // independent of the (slightly async) React state update above.
    if (submissionInFlight.current) return;

    setOrderError(null);

    // Retry path: order already exists, just re-open payment for it.
    if (placedOrder) {
      submissionInFlight.current = true;
      await startPayment(placedOrder, email.trim(), shippingSnapshot?.phone ?? '', shippingSnapshot?.full_name ?? '');
      submissionInFlight.current = false;
      return;
    }

    setEmailError(null);

    if (!EMAIL_PATTERN.test(email.trim())) {
      setEmailError('Enter a valid email address.');
      return;
    }

    if (!shippingSnapshot) {
      setOrderError(
        user ? 'Please select or add a delivery address.' : 'Please enter your delivery address.'
      );
      return;
    }

    if (displayItems.length === 0) {
      setOrderError('Your bag is empty.');
      return;
    }

    submissionInFlight.current = true;
    setPaymentPhase('creating_order');

    // Guest checkout: make sure a session exists so the order has an owner.
    if (!sessionUser) {
      const { error: guestError } = await ensureGuestSession();
      if (guestError) {
        submissionInFlight.current = false;
        setPaymentPhase('form');
        setOrderError(guestError.message);
        return;
      }
    }

    const shippingAddress = {
      ...shippingSnapshot,
      email: email.trim(),
    };

    const { data, error } = await createOrder(
      displayItems,
      shippingAddress,
      shippingAddressId,
      shippingCharge
    );

    if (error || !data) {
      submissionInFlight.current = false;
      setPaymentPhase('form');

      if (error?.type === 'not_authenticated') {
        setOrderError('We could not start your order session. Please refresh the page and try again.');
      } else if (error?.type === 'insufficient_stock') {
        setOrderError(`Sorry, "${error.productName}" no longer has enough stock for this quantity.`);
      } else if (error?.type === 'variant_not_found') {
        setOrderError(`${error.itemLabel} is no longer available. Please review your bag.`);
      } else if (error?.type === 'empty_cart') {
        setOrderError('Your bag is empty.');
      } else {
        setOrderError(error?.message ?? 'We could not place your order. Please try again.');
      }
      return;
    }

    // Internal order now exists — lock the form and never create a
    // second one on subsequent retries within this session.
    setPlacedOrder(data);

    if (Math.round(data.total * 100) !== Math.round(total * 100)) {
      setPaymentPhase('payment_dismissed');
      setOrderError('Your order total changed. Review the updated amount before continuing.');
      submissionInFlight.current = false;
      return;
    }
    await startPayment(data, email.trim(), shippingSnapshot.phone, shippingSnapshot.full_name);
    submissionInFlight.current = false;
  };

  // Prevent hydration mismatch
  if (!hasHydrated) return null;

  const submitLabel = (() => {
    switch (paymentPhase) {
      case 'creating_order':
        return 'Placing Your Order…';
      case 'creating_payment':
        return 'Preparing Secure Payment…';
      case 'awaiting_payment':
        return 'Waiting For Payment…';
      case 'verifying':
        return 'Confirming Payment…';
      case 'payment_dismissed':
        return 'Retry Payment';
      default:
        return 'Proceed To Payment';
    }
  })();

  return (
    <>
      <main className="bg-ivory">
        <section className="border-b border-beige bg-gradient-to-b from-cream/70 to-ivory">
          <div className="luxury-container py-5 sm:py-6">
            <nav
              aria-label="Breadcrumb"
              className="mb-5 flex flex-wrap items-center gap-2 text-[10px] uppercase tracking-[0.22em] text-ink-muted sm:text-[11px]"
            >
              <Link href="/" className="hover:text-maroon">
                Home
              </Link>

              <span>/</span>

              <Link href="/shop" className="hover:text-maroon">
                Shop
              </Link>

              <span>/</span>

              <span className="text-ink-soft">Checkout</span>
            </nav>

            <div className="max-w-2xl">
              <span className="mb-3 block font-body text-[10px] uppercase tracking-[0.3em] text-gold sm:text-xs">
                Secure Checkout
              </span>

              <h1 className="font-heading text-4xl leading-tight text-charcoal sm:text-5xl lg:text-6xl">
                Complete Your Order
              </h1>

              <p className="mt-4 max-w-xl text-sm leading-7 text-ink-muted sm:text-base">
                Confirm your contact details and delivery address, then pay securely via
                Razorpay — cards, UPI, netbanking, and wallets are all supported.
              </p>
            </div>
          </div>
        </section>

        <section className="py-8 sm:py-12 lg:py-16">
          <div className="luxury-container">
            {displayItems.length === 0 ? (
              <div className="mx-auto max-w-xl border border-beige bg-white px-6 py-12 text-center">
                <h2 className="font-heading text-3xl text-charcoal">
                  Your bag is empty
                </h2>

                <p className="mx-auto mt-4 max-w-sm text-sm leading-7 text-ink-muted">
                  Add handcrafted Chikankari pieces to your bag before checkout.
                </p>

                <Link
                  href="/shop"
                  className="btn-luxury btn-luxury-primary mt-8 inline-flex"
                >
                  Continue Shopping
                </Link>
              </div>
            ) : (
              <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_420px] lg:gap-12">
                <form
                  onSubmit={handleSubmit}
                  noValidate
                  className="space-y-6 border border-beige bg-white p-5 sm:p-7 lg:p-8"
                >
                  {!isAuthLoading && !user && (
                    <p className="border border-beige bg-cream/55 px-4 py-3 text-sm leading-6 text-ink-muted">
                      You&apos;re checking out as a guest — no account needed.{' '}
                      <Link
                        href={`/login?next=${encodeURIComponent('/checkout' + (isBuyNowMode ? '?mode=buy-now' : ''))}`}
                        className="text-maroon underline underline-offset-2 hover:text-gold"
                      >
                        Sign in
                      </Link>{' '}
                      to use saved addresses.
                    </p>
                  )}

                  <div>
                    <span className="mb-2 block font-body text-[10px] uppercase tracking-[0.26em] text-gold">
                      Contact Details
                    </span>

                    <h2 className="font-heading text-2xl text-charcoal sm:text-3xl">
                      Customer Information
                    </h2>
                  </div>

                  <label className="block">
                    <span className="mb-2 block text-xs uppercase tracking-[0.18em] text-ink-muted">
                      Email Address
                    </span>

                    <input
                      required
                      type="email"
                      name="email"
                      placeholder="Your email address"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      disabled={isFormLocked}
                      className="w-full border border-beige bg-ivory px-4 py-3 text-sm text-charcoal outline-none transition-colors focus:border-gold disabled:cursor-not-allowed disabled:opacity-60"
                    />
                    {emailError && (
                      <span className="mt-1 block text-xs text-red-600">{emailError}</span>
                    )}
                  </label>

                  <div className="pt-4">
                    <span className="mb-2 block font-body text-[10px] uppercase tracking-[0.26em] text-gold">
                      Shipping Details
                    </span>

                    <h2 className="font-heading text-2xl text-charcoal sm:text-3xl">
                      Delivery Address
                    </h2>
                  </div>

                  {isLoadingAddresses ? (
                    <p className="text-sm text-ink-muted">Loading your saved addresses…</p>
                  ) : addressesError ? (
                    <p className="text-sm text-red-600">{addressesError}</p>
                  ) : showAddressForm ? (
                    <div className="space-y-4">
                      {addressFormError && (
                        <p className="border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                          {addressFormError}
                        </p>
                      )}

                      <AddressForm
                        initialData={user ? undefined : (guestAddress ?? undefined)}
                        forceDefault={!!user && addresses.length === 0}
                        isSubmitting={isSavingAddress}
                        submitLabel={user ? 'Save & Use This Address' : 'Use This Address'}
                        onSubmit={handleSaveAddress}
                        onCancel={
                          user ? () => setIsAddingAddress(false) : guestAddress ? () => setIsAddingAddress(false) : undefined
                        }
                      />

                      {!!user && addresses.length === 0 && (
                        <p className="text-xs text-ink-muted">
                          This will be saved to your account so future checkouts are faster.
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {addresses.map((address) => {
                        const isSelected = address.id === selectedAddressId;

                        return (
                          <label
                            key={address.id}
                            className={`flex items-start gap-3 border p-4 transition-colors ${
                              isFormLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                            } ${
                              isSelected ? 'border-gold bg-gold/5' : 'border-beige hover:border-gold/50'
                            }`}
                          >
                            <input
                              type="radio"
                              name="shippingAddress"
                              className="mt-1 h-4 w-4 accent-maroon"
                              checked={isSelected}
                              disabled={isFormLocked}
                              onChange={() => setSelectedAddressId(address.id)}
                            />

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-subheading text-sm text-charcoal">
                                  {address.full_name}
                                </span>
                                {address.is_default && (
                                  <span className="bg-gold/15 px-2 py-0.5 text-[10px] uppercase tracking-[0.15em] text-gold">
                                    Default
                                  </span>
                                )}
                              </div>

                              <p className="mt-1 text-sm leading-6 text-ink-muted">
                                {address.address_line1}
                                {address.address_line2 ? `, ${address.address_line2}` : ''}
                                <br />
                                {address.city}, {address.state} — {address.pincode}
                                <br />
                                Phone: {address.phone}
                              </p>
                            </div>
                          </label>
                        );
                      })}

                      {!user && guestAddress && (
                        <div className="flex items-start justify-between gap-3 border border-gold bg-gold/5 p-4">
                          <div className="min-w-0 flex-1">
                            <span className="font-subheading text-sm text-charcoal">{guestAddress.full_name}</span>
                            <p className="mt-1 text-sm leading-6 text-ink-muted">
                              {guestAddress.address_line1}
                              {guestAddress.address_line2 ? `, ${guestAddress.address_line2}` : ''}
                              <br />
                              {guestAddress.city}, {guestAddress.state} — {guestAddress.pincode}
                              <br />
                              Phone: {guestAddress.phone}
                            </p>
                          </div>
                          {!isFormLocked && (
                            <button
                              type="button"
                              onClick={() => setIsAddingAddress(true)}
                              className="text-sm text-maroon transition-colors hover:text-gold"
                            >
                              Edit
                            </button>
                          )}
                        </div>
                      )}

                      {!!user && !isFormLocked && (
                        <button
                          type="button"
                          onClick={() => setIsAddingAddress(true)}
                          className="text-sm text-maroon transition-colors hover:text-gold"
                        >
                          + Add A New Address
                        </button>
                      )}
                    </div>
                  )}

                  <div className="border border-beige bg-cream/55 p-4">
                    <p className="text-sm leading-7 text-ink-muted">
                      {placedOrder
                        ? `Order ${placedOrder.order_number} is reserved. Complete payment securely via Razorpay to confirm it.`
                        : 'Payment is processed securely by Razorpay — cards, UPI, netbanking, and wallets accepted. You will not be charged until you approve the payment.'}
                    </p>
                  </div>

                  {orderError && (
                    <div className="space-y-2 border border-red-200 bg-red-50 p-4">
                      <p className="text-sm leading-6 text-red-700">{orderError}</p>
                      {placedOrder && (
                        <p className="text-xs leading-5 text-red-800/80">
                          No duplicate order will be created when you retry. If your bank already
                          deducted money, check{' '}
                          <Link
                            href={`/order-confirmation/${placedOrder.id}`}
                            className="font-medium underline hover:text-maroon"
                          >
                            your order status
                          </Link>{' '}
                          before paying again.
                        </p>
                      )}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={isPlacingOrder || isAddingAddress}
                    className="btn-luxury btn-luxury-primary w-full disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {submitLabel}
                  </button>
                </form>

                <aside className="h-fit border border-beige bg-white p-5 sm:p-6 lg:sticky lg:top-28">
                  <div className="mb-5 flex items-center justify-between">
                    <h2 className="font-heading text-2xl text-charcoal">
                      Order Summary
                    </h2>

                    <span className="text-xs uppercase tracking-[0.18em] text-ink-muted">
                      {itemCount} items
                    </span>
                  </div>

                  <div className="divide-y divide-beige/70">
                    {displayItems.map((item) => {
                      const itemKey = `${item.product.id}-${item.selectedSize}-${item.selectedColor}`;
                      const productImage = getProductImage(item.product);

                      return (
                        <div key={itemKey} className="flex gap-4 py-4">
                          <div className="relative h-24 w-20 shrink-0 overflow-hidden bg-beige">
                            <Image
                              src={productImage}
                              alt={item.product.name}
                              fill
                              sizes="80px"
                              unoptimized={isSupabaseImageUrl(productImage)}
                              className="object-cover"
                            />
                          </div>

                          <div className="min-w-0 flex-1">
                            <h3 className="line-clamp-2 font-subheading text-base leading-snug text-charcoal">
                              {item.product.name}
                            </h3>

                            <p className="mt-1 text-[11px] uppercase tracking-[0.16em] text-ink-muted">
                              {item.selectedSize} / {item.selectedColor}
                            </p>

                            <p className="mt-2 text-sm text-ink-muted">
                              Qty: {item.quantity}
                            </p>
                          </div>

                          <p className="shrink-0 text-sm text-charcoal">
                            {formatPrice(item.unitPrice * item.quantity)}
                          </p>
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-5 space-y-3 border-t border-beige pt-5">
                    <div className="flex items-center justify-between text-sm text-ink-muted">
                      <span>Subtotal</span>
                      <span>{formatPrice(placedOrder?.subtotal ?? displaySubtotal)}</span>
                    </div>

                    <div className="flex items-center justify-between text-sm text-ink-muted">
                      <span>Delivery</span>
                      <span>{shippingCharge > 0 ? formatPrice(shippingCharge) : 'Free'}</span>
                    </div>

                    <div className="flex items-center justify-between border-t border-beige pt-4">
                      <span className="font-body text-xs uppercase tracking-[0.2em] text-ink-muted">
                        Total
                      </span>

                      <span className="font-heading text-2xl text-charcoal">
                        {formatPrice(total)}
                      </span>
                    </div>
                  </div>
                </aside>
              </div>
            )}
          </div>
        </section>
      </main>
    </>
  );
}
