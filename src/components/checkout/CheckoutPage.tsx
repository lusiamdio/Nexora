import React, { useState, useEffect, useMemo } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ShieldCheck,
  Clock,
  CreditCard,
  CheckCircle2,
  AlertTriangle,
  Download,
  Lock,
  Calendar,
  ExternalLink,
  Copy,
  Check,
  Ticket as TicketIcon,
  Receipt,
  Loader2,
  X,
  Coins,
} from 'lucide-react';
import QRCode from 'qrcode';
import confetti from 'canvas-confetti';
import { Event, Order, Ticket, AuthUser } from '../../types';
import { store } from '../../lib/store';
import { formatCurrency, formatEventDate, formatEventTime } from '../../lib/currencies';
import { isSafeHttpsUrl, isValidEmail } from '../../lib/security';
import { recoverStripeOrderFromServer, sendTicketConfirmationEmail } from '../../lib/supabase';
import {
  fetchPaymentGatewayStatus,
  initializeGatewayPayment,
  verifyGatewayPayment,
  PaymentGatewayStatus,
  LivePaymentGatewayProvider,
} from '../../lib/payments';

interface CheckoutPageProps {
  event: Event;
  selectedItems: Array<{ tierId: string; quantity: number }>;
  currentUser?: AuthUser | null;
  onBack: () => void;
  onTicketsIssued: (tickets: Ticket[]) => void;
  onGoToWallet: () => void;
  theme?: 'light' | 'dark';
}

type PaymentRailId = 'card';

interface SettlementStage {
  id: string;
  label: string;
  detail: string;
}

export const CheckoutPage: React.FC<CheckoutPageProps> = ({
  event,
  selectedItems,
  currentUser,
  onBack,
  onTicketsIssued,
  onGoToWallet,
  theme = 'dark',
}) => {
  const isDark = theme === 'dark';

  // Checkout Flow:
  // 1: Attendee & Custom Questions
  // 2: Payment Rail & Authorization
  // 3: Live Settlement & Issuance Pipeline
  // 4: Confirmed Receipt & QR Passports
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);

  // 15-minute inventory reservation hold timer
  const [holdSecondsLeft, setHoldSecondsLeft] = useState(15 * 60);

  // Attendee Form
  const [name, setName] = useState(currentUser?.name || '');
  const [email, setEmail] = useState(currentUser?.email || '');
  const [phone, setPhone] = useState(currentUser?.phone || '');
  const [customAnswers, setCustomAnswers] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    event.customQuestions?.forEach(q => {
      if (q.type === 'checkbox') initial[q.id] = 'No';
      else if (q.type === 'dropdown' && q.options?.length) initial[q.id] = q.options[0];
      else initial[q.id] = '';
    });
    return initial;
  });

  // Promo / Voucher state
  const [promoCodeInput, setPromoCodeInput] = useState('');
  const [appliedPromo, setAppliedPromo] = useState<{
    code: string;
    discountPct: number;
    discountMinor?: number;
  } | null>(null);
  const [promoError, setPromoError] = useState('');

  // Cashless & Loyalty Credits (NXR) redemption state
  const [applyCredits, setApplyCredits] = useState(false);
  const [customCreditsTokens, setCustomCreditsTokens] = useState<string>('');

  // Primary payment rail: Stripe
  const [selectedRail, setSelectedRail] = useState<PaymentRailId>('card');

  // Payment rail inputs
  const [cardHolder, setCardHolder] = useState(currentUser?.name || '');

  // Errors & feedback
  const [formError, setFormError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Live gateway capabilities & active authorization session
  const [gatewayStatus, setGatewayStatus] = useState<PaymentGatewayStatus | null>(null);
  const [pendingGatewayTx, setPendingGatewayTx] = useState<{
    order: Order;
    provider: LivePaymentGatewayProvider;
    methodLabel: string;
    mode: 'redirect';
    authorizationUrl?: string;
    gatewayReference?: string;
    customerMessage?: string;
  } | null>(null);
  const [isVerifyingPayment, setIsVerifyingPayment] = useState(false);
  const [verificationNotice, setVerificationNotice] = useState<string | null>(null);

  // Settlement pipeline & issued pass state
  const [settlementStageIdx, setSettlementStageIdx] = useState(0);
  const [order, setOrder] = useState<Order | null>(null);
  const [issuedTickets, setIssuedTickets] = useState<Ticket[]>([]);
  const [ticketQrs, setTicketQrs] = useState<Record<string, string>>({});
  const [isProcessing, setIsProcessing] = useState(false);
  const stripeReturnProcessedRef = React.useRef(false);

  useEffect(() => {
    void fetchPaymentGatewayStatus().then((status) => {
      if (status) setGatewayStatus(status);
    });
  }, []);

  // Inventory reservation countdown
  useEffect(() => {
    if (step >= 3) return;
    const timer = window.setInterval(() => {
      setHoldSecondsLeft(prev => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [step]);

  const holdMinutes = Math.floor(holdSecondsLeft / 60);
  const holdSeconds = holdSecondsLeft % 60;
  const holdFormatted = `${String(holdMinutes).padStart(2, '0')}:${String(holdSeconds).padStart(2, '0')}`;
  const isHoldExpiringSoon = holdSecondsLeft > 0 && holdSecondsLeft <= 120;
  const isHoldExpired = holdSecondsLeft === 0;

  // Card processor routed globally via Stripe 3DS
  const regionalCardGateway: Order['paymentProvider'] = 'stripe_card';
  const cardProcessorLabel = 'Stripe 3DS';

  // Line items & authoritative fee calculation (synced 1:1 with store.createOrder)
  const orderItemsWithDetails = useMemo(
    () =>
      selectedItems.map(item => {
        const tier = event.tickets.find(t => t.id === item.tierId);
        return {
          tierId: item.tierId,
          tierName: tier ? tier.name : 'General Admission',
          unitPriceMinor: tier ? tier.priceMinor : 0,
          quantity: item.quantity,
          subtotalMinor: (tier ? tier.priceMinor : 0) * item.quantity,
        };
      }),
    [selectedItems, event.tickets]
  );

  const attendeeCreditWallet = useMemo(() => {
    const lookupEmail = (email || currentUser?.email || '').trim().toLowerCase();
    return store.getCreditWalletForEmail(lookupEmail, name || currentUser?.name || 'Attendee', event.currency);
  }, [email, currentUser?.email, currentUser?.name, name, event.currency, step]);

  const basePricing = useMemo(
    () => store.calculateOrderSummary(selectedItems, event.id, appliedPromo?.code, 0),
    [selectedItems, event.id, appliedPromo?.code]
  );

  const maxRedeemableCredits = Math.min(attendeeCreditWallet.balanceTokens, basePricing.totalMinor);
  const parsedCustomCredits = customCreditsTokens.trim() === ''
    ? maxRedeemableCredits
    : Math.max(0, Math.min(maxRedeemableCredits, Math.floor(Number(customCreditsTokens) || 0)));
  const requestedCreditsTokens = applyCredits ? parsedCustomCredits : 0;

  const feeRate = store.getServiceFeeRate();
  const pricing = useMemo(
    () => store.calculateOrderSummary(selectedItems, event.id, appliedPromo?.code, requestedCreditsTokens),
    [selectedItems, event.id, appliedPromo?.code, requestedCreditsTokens]
  );

  const subtotal = pricing.subtotalMinor;
  const discountAmount = pricing.discountMinor;
  const fees = pricing.feeMinor;
  const creditsRedeemedMinor = pricing.creditsRedeemedMinor;
  const total = pricing.totalMinor;
  const totalTickets = selectedItems.reduce((acc, item) => acc + item.quantity, 0);
  const isFreeOrder = total === 0;
  const isSettledFullyByCredits = isFreeOrder && creditsRedeemedMinor > 0;

  const paymentGate = useMemo(
    () => store.canOrganizerReceivePayment(event, total + creditsRedeemedMinor),
    [event, total, creditsRedeemedMinor]
  );

  // Ordered payment rail: Stripe 3DS Card only
  const orderedRails = useMemo(() => {
    const base: Array<{
      id: PaymentRailId;
      title: string;
      subtitle: string;
      badge?: string;
      icon: 'card';
    }> = [
      {
        id: 'card',
        title: 'Debit or Credit Card (Stripe)',
        subtitle: 'Visa, Mastercard & Global Cards · Processed via Stripe 3DS',
        badge: 'Primary',
        icon: 'card',
      },
    ];

    return base;
  }, []);

  const settlementStages: SettlementStage[] = useMemo(() => {
    const railName = isFreeOrder ? 'Complimentary Allocation' : cardProcessorLabel;

    return [
      {
        id: 'lock',
        label: 'Locking Tier Inventory',
        detail: `Reserving ${totalTickets} ${totalTickets === 1 ? 'pass' : 'passes'} under exclusive hold`,
      },
      {
        id: 'auth',
        label: isFreeOrder ? 'Validating Zero-Balance Allocation' : `Authorizing ${railName}`,
        detail: isFreeOrder ? 'Applying voucher / free admission authorization' : 'Verifying encrypted settlement handshake',
      },
      {
        id: 'ledger',
        label: 'Crediting Organizer Nexora Wallet',
        detail: 'Escrowing net ticket proceeds until event ends & balancing ledger',
      },
      {
        id: 'mint',
        label: 'Minting Cryptographic QR Passports',
        detail: `Signing unique gate tokens for ${email.trim()}`,
      },
    ];
  }, [isFreeOrder, cardProcessorLabel, totalTickets, email]);

  const handleCopy = (key: string, value: string) => {
    navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 2200);
  };

  const handleApplyPromo = (e?: React.FormEvent) => {
    e?.preventDefault();
    setPromoError('');
    const code = promoCodeInput.trim().toUpperCase();
    if (!code) return;

    const validPromo = store.validatePromoCode(code, event.id);
    if (validPromo) {
      setAppliedPromo({
        code: validPromo.code,
        discountPct: validPromo.discountPercentage,
        discountMinor: validPromo.discountMinor,
      });
      setPromoCodeInput('');
    } else {
      setPromoError('Voucher code is invalid, expired, or not eligible for this event.');
    }
  };

  const handleRefreshHold = () => {
    setFormError(null);
    setHoldSecondsLeft(15 * 60);
  };

  const validateStep1 = (): string | null => {
    if (isHoldExpired) {
      return 'Your 15-minute ticket reservation expired. Refresh your hold to verify live availability.';
    }
    if (!name.trim() || name.trim().length < 2) {
      return 'Enter the full legal name of the primary pass holder.';
    }
    if (!isValidEmail(email)) {
      return 'Enter a valid email address for QR passport and receipt delivery.';
    }
    if (event.customQuestions?.length) {
      for (const q of event.customQuestions) {
        if (q.required) {
          const val = (customAnswers[q.id] || '').trim();
          if (!val || (q.type === 'checkbox' && val !== 'Yes')) {
            return `Please complete the required field: "${q.label}".`;
          }
        }
      }
    }
    const freshEvent = store.getEventById(event.id) || event;
    for (const item of selectedItems) {
      const tier = freshEvent.tickets.find(t => t.id === item.tierId);
      if (!tier) return 'Selected ticket tier is no longer available.';
      if (tier.remaining < item.quantity) {
        return `Only ${tier.remaining} remaining for ${tier.name}. Adjust quantity on the event page.`;
      }
    }
    return null;
  };

  const handleContinueToPayment = (e: React.FormEvent) => {
    e.preventDefault();
    const err = validateStep1();
    if (err) {
      setFormError(err);
      return;
    }
    setFormError(null);
    if (!cardHolder.trim()) setCardHolder(name.trim());
    setStep(2);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const validatePaymentRail = (): {
    error: string | null;
    provider: Order['paymentProvider'];
    methodLabel: string;
  } => {
    if (isFreeOrder) {
      if (isSettledFullyByCredits) {
        return {
          error: null,
          provider: 'nexora_credits',
          methodLabel: `NXR Cashless Credits (${creditsRedeemedMinor.toLocaleString()} NXR)`,
        };
      }
      return {
        error: null,
        provider: 'sandbox',
        methodLabel: 'Complimentary Admission (100% Covered)',
      };
    }

    if (isHoldExpired) {
      return {
        error: 'Your reservation timer expired. Refresh your hold before authorizing payment.',
        provider: 'sandbox',
        methodLabel: '',
      };
    }

    if (!cardHolder.trim() || cardHolder.trim().length < 2) {
      return { error: 'Enter the cardholder name for billing verification.', provider: 'stripe_card', methodLabel: '' };
    }
    return {
      error: null,
      provider: 'stripe_card',
      methodLabel: `Bank Card (${cardProcessorLabel})`,
    };
  };

  const completeVerifiedIssuance = async (
    reservedOrder: Order,
    provider: Order['paymentProvider'],
    methodLabel: string,
    gatewayReference?: string
  ) => {
    setSettlementStageIdx(2);
    const finalizeRes = await store.finalizeOrderPaymentAsync(
      reservedOrder.id,
      provider,
      methodLabel,
      gatewayReference
    );
    if (!finalizeRes.success || finalizeRes.tickets.length === 0) {
      throw new Error(finalizeRes.error || 'Payment settlement failed. No funds were captured.');
    }

    const finalOrder = finalizeRes.order || reservedOrder;
    setOrder(finalOrder);

    setSettlementStageIdx(3);
    const tickets = finalizeRes.tickets;
    const qrs: Record<string, string> = {};
    for (const t of tickets) {
      try {
        qrs[t.id] = await QRCode.toDataURL(t.qrPayload, {
          width: 360,
          margin: 1,
          color: { dark: '#0A0A0C', light: '#FFFFFF' },
        });
      } catch (err) {
        console.error('QR generation error:', err);
      }
    }

    setTicketQrs(qrs);
    setIssuedTickets(tickets);
    onTicketsIssued(tickets);

    void sendTicketConfirmationEmail({
      customerEmail: finalOrder.customerEmail,
      customerName: finalOrder.customerName,
      eventTitle: event.title,
      orderReference: finalOrder.orderReference,
      tickets: tickets.map((t) => ({
        ticketCode: t.ticketCode,
        tierName: t.tierName,
        eventVenue: t.eventVenue,
      })),
    });

    try {
      sessionStorage.removeItem('nexora_pending_stripe_checkout');
      const currentParams = new URLSearchParams(window.location.search);
      if (currentParams.has('session_id') || currentParams.has('ref')) {
        window.history.replaceState(
          { view: 'checkout', eventId: event.id },
          '',
          window.location.pathname
        );
      }
    } catch {
      // Non-fatal
    }

    setPendingGatewayTx(null);
    await new Promise(r => window.setTimeout(r, 220));
    setStep(4);

    try {
      confetti({
        particleCount: 75,
        spread: 68,
        origin: { y: 0.6 },
      });
    } catch {
      // Ignore confetti errors in headless environments
    }
  };

  const handleVerifyPendingGateway = async (silent = false) => {
    if (!pendingGatewayTx || isVerifyingPayment) return;
    if (!silent) {
      setVerificationNotice(null);
    }
    setIsVerifyingPayment(true);
    try {
      const verifyRes = await verifyGatewayPayment({
        provider: pendingGatewayTx.provider,
        orderReference: pendingGatewayTx.order.orderReference,
        gatewayReference: pendingGatewayTx.gatewayReference,
        amountMinor: pendingGatewayTx.order.totalMinor,
        currency: pendingGatewayTx.order.currency,
      });

      if (verifyRes.verified) {
        await completeVerifiedIssuance(
          pendingGatewayTx.order,
          pendingGatewayTx.provider,
          verifyRes.gatewayReference
            ? `${pendingGatewayTx.methodLabel} · Ref ${verifyRes.gatewayReference}`
            : pendingGatewayTx.methodLabel,
          pendingGatewayTx.gatewayReference || verifyRes.gatewayReference
        );
      } else if (verifyRes.status === 'failed') {
        setPendingGatewayTx(null);
        setFormError(verifyRes.message || 'Gateway declined the payment authorization.');
        setStep(2);
      } else if (!silent) {
        setVerificationNotice(
          verifyRes.message || 'Payment not confirmed yet by gateway. Complete authorization and click Verify again.'
        );
      }
    } catch (err: any) {
      if (!silent) {
        setVerificationNotice(err?.message || 'Unable to verify transaction yet.');
      }
    } finally {
      setIsVerifyingPayment(false);
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined' || stripeReturnProcessedRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get('session_id')?.trim();
    const orderRef = params.get('ref')?.trim();
    if (!sessionId || !orderRef) return;

    stripeReturnProcessedRef.current = true;
    setStep(3);
    setSettlementStageIdx(1);
    setIsVerifyingPayment(true);
    setVerificationNotice('Confirming Stripe Checkout authorization...');

    void (async () => {
      try {
        let matchedOrder: Order | null = null;
        let methodLabel = `Bank Card (${cardProcessorLabel})`;

        try {
          const raw = sessionStorage.getItem('nexora_pending_stripe_checkout');
          if (raw) {
            const parsed = JSON.parse(raw) as {
              order?: Order;
              methodLabel?: string;
            };
            if (parsed?.order?.orderReference === orderRef) {
              matchedOrder = parsed.order;
              if (parsed.methodLabel) methodLabel = parsed.methodLabel;
            }
          }
        } catch {
          // Non-fatal
        }

        const recovered = await recoverStripeOrderFromServer({
          sessionId,
          orderReference: orderRef,
        });

        const effectiveOrder = recovered.order || matchedOrder;
        if (!effectiveOrder) {
          throw new Error(recovered.error || 'Unable to locate checkout order for this Stripe session.');
        }

        store.registerOrderSnapshot(effectiveOrder);
        setOrder(effectiveOrder);
        setName(effectiveOrder.customerName);
        setEmail(effectiveOrder.customerEmail);
        if (effectiveOrder.customerPhone) setPhone(effectiveOrder.customerPhone);

        if (recovered.recovered && recovered.paid) {
          await completeVerifiedIssuance(
            effectiveOrder,
            'stripe_card',
            recovered.paymentIntentId
              ? `${methodLabel} · Ref ${recovered.paymentIntentId}`
              : methodLabel,
            sessionId
          );
          return;
        }

        const verifyRes = await verifyGatewayPayment({
          provider: 'stripe_card',
          orderReference: effectiveOrder.orderReference,
          gatewayReference: sessionId,
          amountMinor: effectiveOrder.totalMinor,
          currency: effectiveOrder.currency,
        });

        if (verifyRes.verified) {
          await completeVerifiedIssuance(
            effectiveOrder,
            'stripe_card',
            verifyRes.gatewayReference ? `${methodLabel} · Ref ${verifyRes.gatewayReference}` : methodLabel,
            sessionId
          );
        } else {
          setPendingGatewayTx({
            order: effectiveOrder,
            provider: 'stripe_card',
            methodLabel,
            mode: 'redirect',
            gatewayReference: sessionId,
          });
          setVerificationNotice(
            verifyRes.message ||
              'Stripe authorization is still pending. Click Verify Payment & Issue Passes to retry.'
          );
        }
      } catch (err: any) {
        setFormError(err?.message || 'Unable to verify your Stripe Checkout session.');
        setStep(2);
      } finally {
        setIsVerifyingPayment(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (step !== 3 || !pendingGatewayTx) return;
    let attempts = 0;
    const interval = window.setInterval(() => {
      attempts += 1;
      if (attempts > 45) {
        window.clearInterval(interval);
        return;
      }
      void handleVerifyPendingGateway(true);
    }, 4500);
    return () => window.clearInterval(interval);
  }, [step, pendingGatewayTx]);

  const handleCompleteOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isProcessing) return;

    const step1Err = validateStep1();
    if (step1Err) {
      setFormError(step1Err);
      return;
    }

    const { error: railErr, provider, methodLabel } = validatePaymentRail();
    if (railErr) {
      setFormError(railErr);
      return;
    }

    setFormError(null);
    setVerificationNotice(null);
    setIsProcessing(true);
    setSettlementStageIdx(0);
    setStep(3);
    window.scrollTo({ top: 0, behavior: 'smooth' });

    try {
      const orderRes = await store.createOrderAsync({
        eventId: event.id,
        customerName: name.trim(),
        customerEmail: email.trim(),
        customerPhone: phone.trim(),
        items: selectedItems,
        promoCode: appliedPromo?.code,
        creditsToRedeemTokens: requestedCreditsTokens,
        customAnswers: event.customQuestions?.length ? customAnswers : undefined,
      });

      if (!orderRes.success || !orderRes.order) {
        throw new Error(orderRes.error || 'Unable to lock inventory for this booking.');
      }

      setOrder(orderRes.order);
      setSettlementStageIdx(1);

      // Zero-balance orders (free passes or 100% NXR credit coverage) settle directly without a PSP
      if (orderRes.order.totalMinor === 0) {
        await completeVerifiedIssuance(orderRes.order, provider, methodLabel);
        return;
      }

      const gatewayProvider = provider as LivePaymentGatewayProvider;
      const initRes = await initializeGatewayPayment({
        provider: gatewayProvider,
        orderReference: orderRes.order.orderReference,
        orderId: orderRes.order.id,
        email: orderRes.order.customerEmail,
        customerName: orderRes.order.customerName,
        phone: phone.trim(),
        eventTitle: event.title,
        amountMinor: orderRes.order.totalMinor,
        currency: orderRes.order.currency,
        callbackUrl: `${window.location.origin}/checkout`,
      });

      if (!initRes.initialized) {
        throw new Error(
          initRes.error || 'Live payment gateway is not configured for this rail yet.'
        );
      }

      if (typeof window !== 'undefined') {
        try {
          sessionStorage.setItem(
            'nexora_pending_stripe_checkout',
            JSON.stringify({
              eventId: event.id,
              event,
              selectedItems,
              order: orderRes.order,
              provider: gatewayProvider,
              methodLabel,
              gatewayReference: initRes.gatewayReference,
              savedAt: Date.now(),
            })
          );
        } catch {
          // Non-fatal
        }
      }

      setPendingGatewayTx({
        order: orderRes.order,
        provider: gatewayProvider,
        methodLabel,
        mode: initRes.mode || 'redirect',
        authorizationUrl: initRes.authorizationUrl,
        gatewayReference: initRes.gatewayReference,
        customerMessage: initRes.customerMessage,
      });
    } catch (err: any) {
      setFormError(err?.message || 'Transaction could not be settled. Review your details and try again.');
      setStep(2);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDownloadQrPass = (ticket: Ticket) => {
    const dataUrl = ticketQrs[ticket.id];
    if (!dataUrl) return;
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `${ticket.ticketCode}-PASS.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleDownloadIcs = () => {
    const startIso = new Date(event.startDate).toISOString().replace(/-|:|\.\d\d\d/g, '');
    const endIso = new Date(event.endDate).toISOString().replace(/-|:|\.\d\d\d/g, '');
    const safeTitle = event.title.replace(/[\r\n]/g, ' ');
    const safeVenue = `${event.venue.name}, ${event.venue.city}, ${event.venue.country}`.replace(/[\r\n]/g, ' ');
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//NEXORA//EventCommerce//EN',
      'BEGIN:VEVENT',
      `UID:${event.id}@nexora.events`,
      `DTSTAMP:${startIso}`,
      `DTSTART:${startIso}`,
      `DTEND:${endIso}`,
      `SUMMARY:${safeTitle}`,
      `LOCATION:${safeVenue}`,
      `DESCRIPTION:Order ${order?.orderReference || ''} · ${issuedTickets.length} Pass(es)`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${event.slug || event.id}.ics`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadReceipt = () => {
    if (!order) return;
    const lines = [
      'NEXORA — OFFICIAL SETTLEMENT RECEIPT',
      '========================================',
      `Order Reference:       ${order.orderReference}`,
      `Transaction Ref:       ${order.transactionReference}`,
      `Settled At:            ${new Date(order.createdAt).toLocaleString()}`,
      `Payment Method:        ${order.paymentMethod}`,
      `Payment Status:        ${order.paymentStatus.toUpperCase()}`,
      '',
      'EVENT DETAILS',
      '----------------------------------------',
      `Event:                 ${event.title}`,
      `Date & Time:           ${formatEventDate(event.startDate)} · ${formatEventTime(event.startDate)}`,
      `Venue:                 ${event.venue.name}, ${event.venue.city}, ${event.venue.country}`,
      '',
      'PASS HOLDER',
      '----------------------------------------',
      `Name:                  ${order.customerName}`,
      `Email:                 ${order.customerEmail}`,
      order.customerPhone ? `Phone:                 ${order.customerPhone}` : null,
      '',
      'ITEMIZED SETTLEMENT',
      '----------------------------------------',
      ...order.items.map(
        i => `${i.quantity}x ${i.tierName} — ${formatCurrency(i.totalPriceMinor, order.currency)}`
      ),
      `Subtotal:              ${formatCurrency(order.subtotalMinor, order.currency)}`,
      order.discountMinor > 0
        ? `Voucher Discount:      -${formatCurrency(order.discountMinor, order.currency)}`
        : null,
      `Service & Clearing:    ${formatCurrency(order.feeMinor, order.currency)}`,
      `TOTAL PAID:            ${formatCurrency(order.totalMinor, order.currency)}`,
      '',
      'ISSUED CRYPTOGRAPHIC PASSES',
      '----------------------------------------',
      ...issuedTickets.map((t, i) => `${i + 1}. ${t.ticketCode} · ${t.tierName} (${t.status.toUpperCase()})`),
    ]
      .filter(Boolean)
      .join('\n');

    const blob = new Blob([lines], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${order.orderReference}-RECEIPT.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const googleCalendarUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(
    event.title
  )}&dates=${new Date(event.startDate).toISOString().replace(/-|:|\.\d\d\d/g, '')}/${new Date(
    event.endDate
  )
    .toISOString()
    .replace(/-|:|\.\d\d\d/g, '')}&details=${encodeURIComponent(
    event.shortSummary || ''
  )}&location=${encodeURIComponent(`${event.venue.name}, ${event.venue.city}`)}`;

  // Shared surface & ring classes (respecting global border reset by using ring-1 & surface depth)
  const surfacePanel = isDark
    ? 'bg-[#0E0E12] ring-1 ring-white/10'
    : 'bg-neutral-50 ring-1 ring-black/10';
  const surfaceInner = isDark
    ? 'bg-[#16161D] ring-1 ring-white/10'
    : 'bg-white ring-1 ring-black/10';
  const inputSurface = isDark
    ? 'bg-black text-white placeholder:text-neutral-500 ring-1 ring-white/15 focus:ring-2 focus:ring-amber-400'
    : 'bg-white text-black placeholder:text-neutral-400 ring-1 ring-black/15 focus:ring-2 focus:ring-black';
  const hairlineDivider = isDark ? 'h-px w-full bg-white/10' : 'h-px w-full bg-black/10';
  const mutedText = isDark ? 'text-neutral-400' : 'text-neutral-600';

  const activeGatewayKeyConfigured = useMemo(() => {
    if (!gatewayStatus) return null;
    return gatewayStatus.providers.stripe_card;
  }, [gatewayStatus]);

  const gatewayStatusLabel = useMemo(() => {
    if (!gatewayStatus) return null;
    if (gatewayStatus.providers.stripe_card) {
      return gatewayStatus.stripeKeyStatus === 'test' ? 'Stripe Test Mode Ready' : 'Live Gateway Ready';
    }
    if (gatewayStatus.stripeKeyStatus === 'expired') return 'Secret Key Expired';
    if (gatewayStatus.stripeKeyConfigured) return 'Secret Key Invalid';
    return 'Secret Key Pending';
  }, [gatewayStatus]);

  return (
    <div
      className={`min-h-screen transition-colors ${
        isDark ? 'bg-black text-white' : 'bg-white text-black'
      }`}
    >
      {/* Top Sticky Settlement Bar */}
      <div
        className={`sticky top-18 z-30 w-full backdrop-blur-md transition-colors ${
          isDark ? 'bg-black/90 text-white' : 'bg-white/90 text-black'
        }`}
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <button
            type="button"
            disabled={step === 3}
            onClick={() => {
              if (step === 2) {
                setFormError(null);
                setStep(1);
              } else {
                onBack();
              }
            }}
            className={`inline-flex items-center gap-2 min-h-10 text-xs font-bold uppercase tracking-wider transition-opacity cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
              isDark ? 'text-white hover:opacity-75' : 'text-black hover:opacity-75'
            }`}
          >
            <ArrowLeft className="w-4 h-4" />
            <span>
              {step === 2 ? 'Attendee Details' : 'Back to Event'}
            </span>
          </button>

          {/* Clean 3-Stage Step Progression (Unboxed Typography) */}
          <nav aria-label="Checkout progress" className="hidden md:flex items-center gap-4 text-xs font-mono">
            {[
              { num: '01', label: 'Details', active: step === 1, done: step > 1 },
              { num: '02', label: 'Settlement', active: step === 2 || step === 3, done: step === 4 },
              { num: '03', label: 'Passports', active: step === 4, done: false },
            ].map((item, idx) => (
              <React.Fragment key={item.num}>
                {idx > 0 && <span className="opacity-25">·</span>}
                <span
                  className={`inline-flex items-center gap-1.5 transition-opacity ${
                    item.active
                      ? isDark
                        ? 'text-white font-bold'
                        : 'text-black font-bold'
                      : item.done
                        ? 'text-emerald-500 font-bold'
                        : 'opacity-40'
                  }`}
                >
                  <span>{item.done ? '✓' : item.num}</span>
                  <span>{item.label}</span>
                </span>
              </React.Fragment>
            ))}
          </nav>

          {/* Live Reservation Hold Timer / Confirmed Ref */}
          <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
            {step < 3 && (
              <div
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg ${
                  isHoldExpired
                    ? 'bg-red-500/15 text-red-500 ring-1 ring-red-500/30'
                    : isHoldExpiringSoon
                      ? 'bg-amber-500/15 text-amber-500 ring-1 ring-amber-500/30'
                      : isDark
                        ? 'bg-[#16161D] text-neutral-300 ring-1 ring-white/10'
                        : 'bg-neutral-100 text-neutral-700 ring-1 ring-black/10'
                }`}
              >
                <Clock className="w-3.5 h-3.5 shrink-0" />
                <span>{isHoldExpired ? 'Hold Expired' : `Hold ${holdFormatted}`}</span>
              </div>
            )}
            {step === 4 && order && (
              <span className="text-emerald-500 font-bold">{order.orderReference}</span>
            )}
          </div>
        </div>
        <div className={hairlineDivider} />
      </div>

      {/* Main Content Container */}
      <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10">
        {/* Global Inline Error Banner */}
        {formError && (step === 1 || step === 2) && (
          <div
            role="alert"
            className={`mb-6 p-4 rounded-2xl flex items-start justify-between gap-3 ${
              isDark
                ? 'bg-red-950/60 text-red-200 ring-1 ring-red-500/40'
                : 'bg-red-50 text-red-900 ring-1 ring-red-300'
            }`}
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
              <div className="space-y-1">
                <p className="text-sm font-semibold">{formError}</p>
                {isHoldExpired && (
                  <button
                    type="button"
                    onClick={handleRefreshHold}
                    className="text-xs font-mono font-bold underline cursor-pointer"
                  >
                    Refresh 15:00 Inventory Hold
                  </button>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setFormError(null)}
              aria-label="Dismiss error"
              className="p-1 opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* STEPS 1 & 2: Two-Column Checkout & Settlement */}
        {(step === 1 || step === 2) && (
          <div className="space-y-8">
            <div className="space-y-2">
              <p className={`text-xs font-mono uppercase tracking-widest ${mutedText}`}>
                {step === 1 ? 'Step 01 · Attendee Verification' : 'Step 02 · Payment Settlement'}
              </p>
              <h1 className="text-2xl sm:text-4xl font-black tracking-tight">
                {step === 1 ? 'Confirm Pass Holder Details' : 'Authorize Payment Settlement'}
              </h1>
              <p className={`text-xs sm:text-sm font-mono ${mutedText}`}>
                {event.title} · {formatEventDate(event.startDate)} · {event.venue.city}, {event.venue.country}
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
              {/* LEFT COLUMN (7 Cols): Active Step Form */}
              <div className="lg:col-span-7 space-y-6">
                {step === 1 && (
                  <form onSubmit={handleContinueToPayment} className="space-y-6" noValidate>
                    <div className={`p-6 sm:p-8 rounded-3xl space-y-5 ${surfacePanel}`}>
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <h2 className="text-lg font-bold tracking-tight">Attendee & Delivery</h2>
                          <p className={`text-xs mt-0.5 ${mutedText}`}>
                            Cryptographic QR passes and your settlement receipt will be issued to this address.
                          </p>
                        </div>
                        {currentUser && (
                          <span className="text-[11px] font-mono text-emerald-500 font-bold shrink-0">
                            Account Synced
                          </span>
                        )}
                      </div>

                      <div className={hairlineDivider} />

                      <div className="space-y-4">
                        <div>
                          <label
                            htmlFor="checkout-name"
                            className={`block text-xs font-mono font-bold mb-1.5 ${mutedText}`}
                          >
                            Full Legal Name *
                          </label>
                          <input
                            id="checkout-name"
                            type="text"
                            autoComplete="name"
                            required
                            value={name}
                            onChange={e => setName(e.target.value)}
                            className={`w-full min-h-11 px-4 py-3 rounded-xl text-sm focus:outline-none transition-shadow ${inputSurface}`}
                            placeholder="e.g. Tendai Chiwenga"
                          />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label
                              htmlFor="checkout-email"
                              className={`block text-xs font-mono font-bold mb-1.5 ${mutedText}`}
                            >
                              Email Address *
                            </label>
                            <input
                              id="checkout-email"
                              type="email"
                              autoComplete="email"
                              required
                              value={email}
                              onChange={e => setEmail(e.target.value)}
                              className={`w-full min-h-11 px-4 py-3 rounded-xl text-sm focus:outline-none transition-shadow ${inputSurface}`}
                              placeholder="name@example.com"
                            />
                          </div>

                          <div>
                            <label
                              htmlFor="checkout-phone"
                              className={`block text-xs font-mono font-bold mb-1.5 ${mutedText}`}
                            >
                              Mobile Number (SMS & Gate Entry)
                            </label>
                            <input
                              id="checkout-phone"
                              type="tel"
                              autoComplete="tel"
                              value={phone}
                              onChange={e => setPhone(e.target.value)}
                              className={`w-full min-h-11 px-4 py-3 rounded-xl text-sm focus:outline-none transition-shadow ${inputSurface}`}
                              placeholder="+27 82 000 0000"
                            />
                          </div>
                        </div>

                        {currentUser?.email &&
                          email.trim().toLowerCase() !== currentUser.email.toLowerCase() && (
                            <p className="text-xs font-mono text-amber-500">
                              Note: Tickets will be delivered to {email.trim() || 'the entered email'}. To view them in your signed-in Vault, keep {currentUser.email}.
                            </p>
                          )}
                      </div>

                      {/* Event Custom Registration Questions (when defined by organizer) */}
                      {event.customQuestions && event.customQuestions.length > 0 && (
                        <>
                          <div className={hairlineDivider} />
                          <div className="space-y-4">
                            <h3 className="text-sm font-bold tracking-tight">Organizer Questions</h3>
                            {event.customQuestions.map(q => (
                              <div key={q.id}>
                                <label
                                  htmlFor={`q-${q.id}`}
                                  className={`block text-xs font-mono font-bold mb-1.5 ${mutedText}`}
                                >
                                  {q.label} {q.required ? '*' : ''}
                                </label>
                                {q.type === 'text' && (
                                  <input
                                    id={`q-${q.id}`}
                                    type="text"
                                    value={customAnswers[q.id] || ''}
                                    onChange={e =>
                                      setCustomAnswers(prev => ({ ...prev, [q.id]: e.target.value }))
                                    }
                                    className={`w-full min-h-11 px-4 py-3 rounded-xl text-sm focus:outline-none ${inputSurface}`}
                                    placeholder="Your response"
                                  />
                                )}
                                {q.type === 'dropdown' && (
                                  <select
                                    id={`q-${q.id}`}
                                    value={customAnswers[q.id] || ''}
                                    onChange={e =>
                                      setCustomAnswers(prev => ({ ...prev, [q.id]: e.target.value }))
                                    }
                                    className={`w-full min-h-11 px-4 py-3 rounded-xl text-sm focus:outline-none ${inputSurface}`}
                                  >
                                    {(q.options || []).map(opt => (
                                      <option key={opt} value={opt}>
                                        {opt}
                                      </option>
                                    ))}
                                  </select>
                                )}
                                {q.type === 'checkbox' && (
                                  <label className="inline-flex items-center gap-2.5 cursor-pointer py-1 text-sm">
                                    <input
                                      id={`q-${q.id}`}
                                      type="checkbox"
                                      checked={customAnswers[q.id] === 'Yes'}
                                      onChange={e =>
                                        setCustomAnswers(prev => ({
                                          ...prev,
                                          [q.id]: e.target.checked ? 'Yes' : 'No',
                                        }))
                                      }
                                      className="w-4 h-4 accent-amber-500"
                                    />
                                    <span>Yes, confirmed</span>
                                  </label>
                                )}
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>

                    <button
                      type="submit"
                      className={`w-full min-h-12 py-4 px-6 rounded-2xl text-xs font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2.5 ${
                        isDark
                          ? 'bg-white text-black hover:bg-neutral-200'
                          : 'bg-black text-white hover:bg-neutral-800'
                      }`}
                    >
                      <span>
                        {isFreeOrder ? 'Continue to Claim Free Passes' : 'Continue to Payment Settlement'}
                      </span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </form>
                )}

                {step === 2 && (
                  <form onSubmit={handleCompleteOrder} className="space-y-6" noValidate>
                    {/* Compact Attendee Summary Strip */}
                    <div className={`px-5 py-4 rounded-2xl flex items-center justify-between gap-4 ${surfacePanel}`}>
                      <div className="min-w-0">
                        <p className={`text-[11px] font-mono uppercase tracking-wider ${mutedText}`}>
                          Issuing {totalTickets} {totalTickets === 1 ? 'Pass' : 'Passes'} To
                        </p>
                        <p className="text-sm font-bold truncate">
                          {name.trim()} · <span className="font-mono font-normal opacity-80">{email.trim()}</span>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setFormError(null);
                          setStep(1);
                        }}
                        className="text-xs font-mono font-bold underline shrink-0 cursor-pointer py-1 px-2"
                      >
                        Edit
                      </button>
                    </div>

                    {/* Payment Rail Selector OR Full Credit / Free Admission */}
                    {isFreeOrder ? (
                      <div className={`p-6 sm:p-8 rounded-3xl space-y-3 ${surfacePanel}`}>
                        <div className="flex items-center gap-2.5 text-emerald-500">
                          <CheckCircle2 className="w-5 h-5" />
                          <h2 className="text-base font-bold tracking-tight">
                            {isSettledFullyByCredits ? 'Settled with NXR Cashless Credits' : 'Complimentary Admission'}
                          </h2>
                        </div>
                        <p className={`text-sm ${mutedText}`}>
                          {isSettledFullyByCredits
                            ? `Your NXR Credit balance covers 100% of this booking (${creditsRedeemedMinor.toLocaleString()} NXR = ${formatCurrency(creditsRedeemedMinor, event.currency)}). Click below to settle and mint your passes immediately.`
                            : `Your order total is ${formatCurrency(0, event.currency)}. No card or mobile wallet authorization is required—click below to mint your cryptographic QR passes immediately.`}
                        </p>
                      </div>
                    ) : (
                      <div className={`p-6 sm:p-8 rounded-3xl space-y-5 ${surfacePanel}`}>
                        {!paymentGate.allowed && (
                          <div
                            role="alert"
                            className={`p-4 rounded-2xl flex items-start gap-3 text-xs ${
                              isDark
                                ? 'bg-amber-950/50 text-amber-200 ring-1 ring-amber-500/40'
                                : 'bg-amber-50 text-amber-900 ring-1 ring-amber-300'
                            }`}
                          >
                            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
                            <span>{paymentGate.reason}</span>
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-4">
                          <div>
                            <h2 className="text-lg font-bold tracking-tight">Select Payment Rail</h2>
                            <p className={`text-xs mt-0.5 ${mutedText}`}>
                              Settling in {event.currency} · Funds settle to the Organizer Nexora Wallet until event completion
                            </p>
                          </div>
                          <Lock className={`w-4 h-4 shrink-0 ${mutedText}`} />
                        </div>

                        <div className="space-y-3">
                          {orderedRails.map(rail => {
                            const isSelected = selectedRail === rail.id;
                            return (
                              <div
                                key={rail.id}
                                className={`rounded-2xl transition-all ${
                                  isSelected
                                    ? isDark
                                      ? 'bg-black ring-2 ring-amber-400'
                                      : 'bg-white ring-2 ring-black'
                                    : isDark
                                      ? 'bg-black/50 ring-1 ring-white/10 hover:ring-white/25'
                                      : 'bg-white/70 ring-1 ring-black/10 hover:ring-black/25'
                                }`}
                              >
                                <label className="flex items-start gap-3.5 p-4 cursor-pointer">
                                  <input
                                    type="radio"
                                    name="paymentRail"
                                    checked={isSelected}
                                    onChange={() => {
                                      setFormError(null);
                                      setSelectedRail(rail.id);
                                    }}
                                    className="mt-1 w-4 h-4 accent-amber-500 cursor-pointer"
                                  />
                                  <div className="flex-1 min-w-0 space-y-1">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="font-bold text-sm inline-flex items-center gap-2">
                                          {rail.icon === 'card' && <CreditCard className="w-4 h-4 text-amber-500" />}
                                          <span>{rail.title}</span>
                                        </span>
                                        {rail.badge && (
                                          <span className="text-[11px] font-mono font-bold text-emerald-500 uppercase tracking-wider">
                                            {rail.badge}
                                          </span>
                                        )}
                                      </div>
                                      <p className={`text-xs ${mutedText}`}>{rail.subtitle}</p>
                                    </div>
                                  </label>

                                  {/* Contextual Inline Configuration Panel */}
                                  {isSelected && rail.id === 'card' && (
                                    <div className="px-4 pb-5 pt-1 space-y-3.5">
                                      <div className={hairlineDivider} />
                                      <div className="pt-2 space-y-3">
                                        <div>
                                          <label
                                            htmlFor="card-holder"
                                            className={`block text-[11px] font-mono font-bold mb-1 ${mutedText}`}
                                          >
                                            Cardholder Name
                                          </label>
                                          <input
                                            id="card-holder"
                                            type="text"
                                            autoComplete="cc-name"
                                            value={cardHolder}
                                            onChange={e => setCardHolder(e.target.value)}
                                            placeholder="Full name as printed on card"
                                            className={`w-full min-h-10 px-3.5 py-2.5 rounded-xl text-sm focus:outline-none ${inputSurface}`}
                                          />
                                        </div>

                                        <div className={`p-3.5 rounded-xl text-xs space-y-1 ${surfaceInner}`}>
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="font-bold">PCI-DSS Hosted {cardProcessorLabel}</span>
                                            {activeGatewayKeyConfigured !== null && gatewayStatusLabel && (
                                              <span
                                                className={`text-[10px] font-mono font-bold uppercase ${
                                                  activeGatewayKeyConfigured
                                                    ? 'text-emerald-500'
                                                    : gatewayStatus?.stripeKeyStatus === 'expired'
                                                      ? 'text-red-500'
                                                      : 'text-amber-500'
                                                }`}
                                              >
                                                {gatewayStatusLabel}
                                              </span>
                                            )}
                                          </div>
                                          {gatewayStatus?.stripeError && !activeGatewayKeyConfigured && (
                                            <p className="text-[11px] font-mono text-amber-500">
                                              {gatewayStatus.stripeError}
                                            </p>
                                          )}
                                          <p className={`text-[11px] font-mono ${mutedText}`}>
                                            You will complete 3D-Secure card entry directly on Stripe&apos;s hosted checkout. Card numbers never touch Nexora servers.
                                          </p>
                                        </div>
                                      </div>
                                    </div>
                                  )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Action Row */}
                    <div className="flex flex-col sm:flex-row gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setFormError(null);
                          setStep(1);
                        }}
                        className={`min-h-12 px-6 py-3.5 rounded-2xl text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer ${surfacePanel}`}
                      >
                        Back
                      </button>
                      <button
                        type="submit"
                        disabled={isProcessing || isHoldExpired || (!isFreeOrder && !paymentGate.allowed)}
                        className={`flex-1 min-h-12 py-4 px-6 text-xs font-bold uppercase tracking-wider rounded-2xl transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2.5 ${
                          isDark
                            ? 'bg-white hover:bg-neutral-200 text-black'
                            : 'bg-black hover:bg-neutral-800 text-white'
                        }`}
                      >
                        <Lock className="w-4 h-4" />
                        <span>
                          {isFreeOrder
                            ? 'Confirm & Issue Free Passes'
                            : `Authorize & Pay ${formatCurrency(total, event.currency)}`}
                        </span>
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* RIGHT COLUMN (5 Cols): Sticky Order Breakdown Dossier */}
              <div className="lg:col-span-5">
                <div className={`p-6 sm:p-8 rounded-3xl space-y-5 sticky top-36 ${surfacePanel}`}>
                  {/* Event Thumbnail Header */}
                  <div className="flex items-center gap-4">
                    <img
                      src={event.coverImage}
                      alt={event.title}
                      className="w-16 h-16 rounded-2xl object-cover shrink-0"
                    />
                    <div className="min-w-0 space-y-1">
                      <p className={`text-[11px] font-mono uppercase tracking-wider ${mutedText}`}>
                        {event.category}
                      </p>
                      <h3 className="text-sm font-bold leading-snug line-clamp-2">{event.title}</h3>
                      <p className={`text-[11px] font-mono ${mutedText}`}>
                        {formatEventDate(event.startDate)} · {formatEventTime(event.startDate)}
                      </p>
                    </div>
                  </div>

                  <div className={hairlineDivider} />

                  {/* Selected Tickets List */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className={`text-xs font-mono uppercase tracking-wider ${mutedText}`}>
                        Passes ({totalTickets})
                      </span>
                      <button
                        type="button"
                        onClick={onBack}
                        className="text-xs font-mono underline opacity-70 hover:opacity-100 cursor-pointer"
                      >
                        Change
                      </button>
                    </div>
                    <div className="space-y-2.5">
                      {orderItemsWithDetails.map(item => (
                        <div key={item.tierId} className="flex items-baseline justify-between gap-3 text-sm">
                          <div className="min-w-0">
                            <span className="font-semibold">
                              {item.quantity}× {item.tierName}
                            </span>
                            <span className={`block text-[11px] font-mono tabular-nums ${mutedText}`}>
                              {formatCurrency(item.unitPriceMinor, event.currency)} each
                            </span>
                          </div>
                          <span className="font-mono font-bold tabular-nums shrink-0">
                            {formatCurrency(item.subtotalMinor, event.currency)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className={hairlineDivider} />

                  {/* Promo / Voucher Code */}
                  <form onSubmit={handleApplyPromo} className="space-y-2">
                    <label
                      htmlFor="promo-code"
                      className={`block text-[11px] font-mono uppercase tracking-wider ${mutedText}`}
                    >
                      Promo or Voucher Code
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="promo-code"
                        type="text"
                        value={promoCodeInput}
                        onChange={e => setPromoCodeInput(e.target.value.toUpperCase())}
                        placeholder="ENTER CODE"
                        className={`flex-1 min-h-10 px-3.5 py-2 text-xs rounded-xl uppercase font-mono focus:outline-none ${inputSurface}`}
                      />
                      <button
                        type="submit"
                        className={`min-h-10 px-4 py-2 text-xs font-bold rounded-xl cursor-pointer transition-colors ${
                          isDark
                            ? 'bg-white text-black hover:bg-neutral-200'
                            : 'bg-black text-white hover:bg-neutral-800'
                        }`}
                      >
                        Apply
                      </button>
                    </div>
                    {appliedPromo && (
                      <div className="flex items-center justify-between text-xs font-mono text-emerald-500 pt-1">
                        <span>
                          Voucher {appliedPromo.code} applied (
                          {appliedPromo.discountMinor && appliedPromo.discountMinor > 0
                            ? `${formatCurrency(appliedPromo.discountMinor, event.currency)} off`
                            : `${appliedPromo.discountPct}% off`}
                          )
                        </span>
                        <button
                          type="button"
                          onClick={() => setAppliedPromo(null)}
                          className="underline cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    )}
                    {promoError && <p className="text-xs text-red-500 font-mono">{promoError}</p>}
                  </form>

                  <div className={hairlineDivider} />

                  {/* NXR Cashless & Loyalty Credit Redemption */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2 text-xs font-bold cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={maxRedeemableCredits <= 0 || step >= 3}
                          checked={applyCredits && maxRedeemableCredits > 0}
                          onChange={e => {
                            setApplyCredits(e.target.checked);
                            if (e.target.checked && !customCreditsTokens) {
                              setCustomCreditsTokens(String(maxRedeemableCredits));
                            }
                          }}
                          className="w-4 h-4 accent-amber-500 cursor-pointer disabled:opacity-40"
                        />
                        <Coins className="w-3.5 h-3.5 text-amber-500" />
                        <span>Redeem NXR Credits</span>
                      </label>
                      <span className={`text-[11px] font-mono tabular-nums ${mutedText}`}>
                        {attendeeCreditWallet.balanceTokens.toLocaleString()} NXR ({formatCurrency(attendeeCreditWallet.balanceTokens, event.currency)})
                      </span>
                    </div>

                    {applyCredits && maxRedeemableCredits > 0 && step < 3 && (
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={0}
                          max={maxRedeemableCredits}
                          value={customCreditsTokens}
                          onChange={e => setCustomCreditsTokens(e.target.value)}
                          className={`flex-1 min-h-9 px-3 py-1.5 rounded-xl text-xs font-mono tabular-nums focus:outline-none ${inputSurface}`}
                          aria-label="NXR Credits to redeem"
                        />
                        <button
                          type="button"
                          onClick={() => setCustomCreditsTokens(String(maxRedeemableCredits))}
                          className={`min-h-9 px-3 py-1.5 rounded-xl text-[11px] font-mono font-bold cursor-pointer ${surfaceInner}`}
                        >
                          Max
                        </button>
                      </div>
                    )}
                  </div>

                  <div className={hairlineDivider} />

                  {/* Financial Ledger Breakdown (Synced 1:1 with store.createOrder) */}
                  <div className="space-y-2.5 text-xs font-mono tabular-nums">
                    <div className="flex justify-between">
                      <span className={mutedText}>Subtotal</span>
                      <span>{formatCurrency(subtotal, event.currency)}</span>
                    </div>
                    {discountAmount > 0 && (
                      <div className="flex justify-between text-emerald-500">
                        <span>Voucher Discount ({appliedPromo?.code})</span>
                        <span>-{formatCurrency(discountAmount, event.currency)}</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className={mutedText}>
                        Service & Clearing ({(feeRate * 100).toFixed(1)}%)
                      </span>
                      <span>{formatCurrency(fees, event.currency)}</span>
                    </div>
                    {creditsRedeemedMinor > 0 && (
                      <div className="flex justify-between text-amber-500">
                        <span>NXR Credits Applied ({creditsRedeemedMinor.toLocaleString()} NXR)</span>
                        <span>-{formatCurrency(creditsRedeemedMinor, event.currency)}</span>
                      </div>
                    )}
                    <div className={hairlineDivider} />
                    <div className="flex justify-between items-baseline text-base font-sans font-black pt-1">
                      <span>Total Due</span>
                      <span className="text-xl font-mono tabular-nums">
                        {formatCurrency(total, event.currency)}
                      </span>
                    </div>
                  </div>

                  <div className={`text-[11px] font-mono text-center flex items-center justify-center gap-2 pt-1 ${mutedText}`}>
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
                    <span>256-Bit TLS · Double-Entry Ledger Protection</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* STEP 3: Live Settlement & Issuance Pipeline */}
        {step === 3 && (
          <div className="py-12 sm:py-20 max-w-xl mx-auto">
            <div className={`p-8 sm:p-10 rounded-3xl space-y-8 ${surfacePanel}`}>
              <div className="text-center space-y-3">
                <div
                  className={`w-14 h-14 rounded-2xl mx-auto flex items-center justify-center ${
                    isDark ? 'bg-black ring-1 ring-white/15' : 'bg-white ring-1 ring-black/10'
                  }`}
                >
                  <Loader2 className="w-7 h-7 animate-spin text-amber-500" />
                </div>
                <p className={`text-xs font-mono uppercase tracking-widest ${mutedText}`}>
                  Live Settlement Pipeline
                </p>
                <h2 className="text-2xl font-black tracking-tight">Securing Your Admission</h2>
                <p className={`text-xs font-mono ${mutedText}`}>
                  Settling {formatCurrency(total, event.currency)} for {totalTickets}{' '}
                  {totalTickets === 1 ? 'pass' : 'passes'}
                </p>
              </div>

              <div className={hairlineDivider} />

              <div className="space-y-4">
                {settlementStages.map((stage, idx) => {
                  const isDone = idx < settlementStageIdx;
                  const isActive = idx === settlementStageIdx;
                  return (
                    <div key={stage.id} className="flex items-start gap-3.5">
                      <div className="mt-0.5 shrink-0">
                        {isDone ? (
                          <CheckCircle2 className="w-5 h-5 text-emerald-500" />
                        ) : isActive ? (
                          <Loader2 className="w-5 h-5 animate-spin text-amber-500" />
                        ) : (
                          <div
                            className={`w-5 h-5 rounded-full ring-1 ${
                              isDark ? 'ring-white/20' : 'ring-black/20'
                            }`}
                          />
                        )}
                      </div>
                      <div className="space-y-0.5">
                        <p
                          className={`text-sm font-bold ${
                            isDone || isActive ? '' : 'opacity-45'
                          }`}
                        >
                          {stage.label}
                        </p>
                        <p className={`text-xs font-mono ${mutedText}`}>{stage.detail}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
              {pendingGatewayTx && (
                <>
                  <div className={hairlineDivider} />
                  <div className={`p-5 rounded-2xl space-y-4 ${surfaceInner}`}>
                    <div className="space-y-1">
                      <p className="text-xs font-mono uppercase tracking-wider text-amber-500 font-bold">
                        Complete Authorization in Stripe
                      </p>
                      <p className={`text-xs ${mutedText}`}>
                        {`Order ${pendingGatewayTx.order.orderReference} has been initialized with Stripe. Complete payment below, then verification will issue your QR passes.`}
                      </p>
                    </div>

                    {pendingGatewayTx.authorizationUrl && isSafeHttpsUrl(pendingGatewayTx.authorizationUrl) && (
                      <a
                        href={pendingGatewayTx.authorizationUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`w-full min-h-11 py-3 px-4 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 transition-colors ${
                          isDark
                            ? 'bg-amber-400 hover:bg-amber-300 text-black'
                            : 'bg-black hover:bg-neutral-800 text-white'
                        }`}
                      >
                        <Lock className="w-4 h-4" />
                        <span>Open Secure Payment Window</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}

                    {verificationNotice && (
                      <p className="text-xs font-mono text-amber-500">{verificationNotice}</p>
                    )}

                    <div className="flex flex-col sm:flex-row gap-2.5">
                      <button
                        type="button"
                        disabled={isVerifyingPayment}
                        onClick={() => void handleVerifyPendingGateway(false)}
                        className={`flex-1 min-h-10 py-2.5 px-4 rounded-xl text-xs font-bold uppercase tracking-wider cursor-pointer transition-colors disabled:opacity-50 ${
                          isDark
                            ? 'bg-emerald-500 hover:bg-emerald-400 text-black'
                            : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                        }`}
                      >
                        {isVerifyingPayment ? 'Checking Gateway...' : 'Verify Payment & Issue Passes'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPendingGatewayTx(null);
                          setVerificationNotice(null);
                          setStep(2);
                        }}
                        className={`min-h-10 py-2.5 px-4 rounded-xl text-xs font-semibold cursor-pointer ${surfacePanel}`}
                      >
                        Change Method
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* STEP 4: Confirmed Settlement Receipt & Digital QR Passports */}
        {step === 4 && (
          <div className="space-y-10 max-w-5xl mx-auto">
            {/* Confirmation Header & Settlement Receipt Card */}
            <div className={`p-6 sm:p-10 rounded-3xl space-y-6 ${surfacePanel}`}>
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                <div className="space-y-2">
                  <div className="inline-flex items-center gap-2 text-xs font-mono font-bold uppercase tracking-wider text-emerald-500">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Settlement Confirmed</span>
                  </div>
                  <h2 className="text-3xl sm:text-4xl font-black tracking-tight">
                    Your Passes Are Ready
                  </h2>
                  <p className={`text-sm max-w-xl ${mutedText}`}>
                    Cryptographic QR passports have been issued to <strong className={isDark ? 'text-white' : 'text-black'}>{email}</strong> and synced to your Ticket Wallet.
                  </p>
                </div>

                <div className="flex flex-wrap gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={onGoToWallet}
                    className={`min-h-11 px-6 py-3 rounded-xl text-xs font-bold uppercase tracking-wider cursor-pointer transition-colors inline-flex items-center gap-2 ${
                      isDark
                        ? 'bg-white text-black hover:bg-neutral-200'
                        : 'bg-black text-white hover:bg-neutral-800'
                    }`}
                  >
                    <TicketIcon className="w-4 h-4" />
                    <span>Open Ticket Wallet</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadReceipt}
                    className={`min-h-11 px-5 py-3 rounded-xl text-xs font-bold uppercase tracking-wider cursor-pointer transition-colors inline-flex items-center gap-2 ${surfaceInner}`}
                  >
                    <Receipt className="w-4 h-4" />
                    <span>Receipt</span>
                  </button>
                </div>
              </div>

              <div className={hairlineDivider} />

              {/* Authoritative Settlement Metadata Grid */}
              {order && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-5 text-xs">
                  <div className="space-y-1">
                    <span className={`font-mono uppercase tracking-wider block ${mutedText}`}>
                      Order Reference
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy('orderRef', order.orderReference)}
                      className="font-mono font-bold tabular-nums inline-flex items-center gap-1.5 cursor-pointer hover:opacity-80"
                    >
                      <span>{order.orderReference}</span>
                      {copiedKey === 'orderRef' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 opacity-60" />
                      )}
                    </button>
                  </div>

                  <div className="space-y-1">
                    <span className={`font-mono uppercase tracking-wider block ${mutedText}`}>
                      Transaction ID
                    </span>
                    <span className="font-mono font-bold tabular-nums block truncate">
                      {order.transactionReference}
                    </span>
                  </div>

                  <div className="space-y-1">
                    <span className={`font-mono uppercase tracking-wider block ${mutedText}`}>
                      Payment Rail
                    </span>
                    <span className="font-semibold block truncate">{order.paymentMethod}</span>
                  </div>

                  <div className="space-y-1">
                    <span className={`font-mono uppercase tracking-wider block ${mutedText}`}>
                      Total Settled
                    </span>
                    <span className="font-mono font-bold tabular-nums text-emerald-500 block">
                      {formatCurrency(order.totalMinor, order.currency)}
                    </span>
                  </div>
                </div>
              )}

              {order && ((order.creditsMintedTokens || 0) > 0 || (order.creditsRedeemedTokens || 0) > 0) && (
                <div className={`p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-xs font-mono ${surfaceInner}`}>
                  <div className="flex items-center gap-2">
                    <Coins className="w-4 h-4 text-amber-500 shrink-0" />
                    <span>
                      {(order.creditsMintedTokens || 0) > 0
                        ? `Minted +${(order.creditsMintedTokens || 0).toLocaleString()} NXR Loyalty Credits (${formatCurrency(order.creditsMintedTokens || 0, order.currency)} value)`
                        : `Settled using ${(order.creditsRedeemedTokens || 0).toLocaleString()} NXR Credits`}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={onGoToWallet}
                    className="font-bold underline cursor-pointer text-amber-500"
                  >
                    View NXR Credit Vault
                  </button>
                </div>
              )}

              <div className={hairlineDivider} />

              {/* Calendar Export & Marketplace Return */}
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className={`text-xs font-mono inline-flex items-center gap-1.5 mr-1 ${mutedText}`}>
                    <Calendar className="w-3.5 h-3.5" />
                    <span>Save to Calendar:</span>
                  </span>
                  <a
                    href={googleCalendarUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`min-h-9 px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-opacity hover:opacity-80 ${surfaceInner}`}
                  >
                    <span>Google Calendar</span>
                    <ExternalLink className="w-3 h-3 opacity-60" />
                  </a>
                  <button
                    type="button"
                    onClick={handleDownloadIcs}
                    className={`min-h-9 px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-opacity hover:opacity-80 ${surfaceInner}`}
                  >
                    <Download className="w-3 h-3 opacity-60" />
                    <span>Apple / Outlook (.ics)</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={onBack}
                  className="text-xs font-mono font-bold underline opacity-75 hover:opacity-100 cursor-pointer py-1"
                >
                  Return to Event Page
                </button>
              </div>
            </div>

            {/* Issued Digital Passports Grid */}
            <div className="space-y-4">
              <div className="flex items-baseline justify-between gap-4">
                <h3 className="text-lg font-bold tracking-tight">
                  Digital Gate Passports ({issuedTickets.length})
                </h3>
                <span className={`text-xs font-mono ${mutedText}`}>
                  {event.venue.name} · {event.venue.city}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {issuedTickets.map((ticket, index) => (
                  <div
                    key={ticket.id}
                    className={`p-6 rounded-3xl space-y-5 ${surfacePanel}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-0.5">
                        <span className={`text-[11px] font-mono uppercase tracking-wider block ${mutedText}`}>
                          Pass {index + 1} of {issuedTickets.length} · Valid Entry
                        </span>
                        <h4 className="font-bold text-base">{ticket.tierName}</h4>
                      </div>
                      <span className="text-xs font-mono font-bold text-emerald-500 uppercase">
                        {ticket.status}
                      </span>
                    </div>

                    {/* Scannable High-Contrast QR Frame */}
                    <div className="p-5 bg-white rounded-2xl flex items-center justify-center">
                      {ticketQrs[ticket.id] ? (
                        <img
                          src={ticketQrs[ticket.id]}
                          alt={`QR pass ${ticket.ticketCode}`}
                          className="w-48 h-48 object-contain"
                        />
                      ) : (
                        <div className="w-48 h-48 flex items-center justify-center text-xs text-black font-mono">
                          Generating QR...
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-3 pt-1">
                      <div className="min-w-0 font-mono text-xs space-y-0.5">
                        <button
                          type="button"
                          onClick={() => handleCopy(ticket.id, ticket.ticketCode)}
                          className="font-bold tracking-wider inline-flex items-center gap-1.5 cursor-pointer hover:opacity-80"
                        >
                          <span>{ticket.ticketCode}</span>
                          {copiedKey === ticket.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="w-3.5 h-3.5 opacity-60" />
                          )}
                        </button>
                        <p className={`text-[11px] truncate ${mutedText}`}>
                          {ticket.attendeeName}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={!ticketQrs[ticket.id]}
                        onClick={() => handleDownloadQrPass(ticket)}
                        className={`min-h-10 px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors shrink-0 ${surfaceInner}`}
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Save PNG</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
