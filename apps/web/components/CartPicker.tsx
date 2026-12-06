"use client";
import { useEffect, useMemo, useState } from "react";
import { formatGel } from "@mandati/shared";
import type { IntentMandate } from "@mandati/shared";
import { MAX_QUANTITY, SHOP_LIST, classify, composeRequest, fetchCatalog, shopAllowed } from "../lib/catalog.ts";
import type { Selectable } from "../lib/catalog.ts";
import { CART } from "../lib/cartText.ts";
import { shopName, t } from "../lib/text.ts";
import { Notice } from "./ui.tsx";

type Catalogs = Record<string, Selectable[] | "down" | undefined>;

/** Store picker, product rows with quantity steppers, a running total. It only writes the request text; the Gateway decides every payment. */
export function CartPicker({ mandate, remainingTetri, disabled, onRequest }: {
  mandate: IntentMandate;
  remainingTetri: number | undefined;
  disabled: boolean;
  onRequest: (text: string) => void;
}) {
  const [catalogs, setCatalogs] = useState<Catalogs>({});
  const [shopId, setShopId] = useState<string>(() => SHOP_LIST.find((s) => shopAllowed(mandate, s))?.id ?? SHOP_LIST[0]!.id);
  const [qty, setQty] = useState<Record<string, number>>({});

  useEffect(() => {
    let live = true;
    void Promise.allSettled(SHOP_LIST.map((s) => fetchCatalog(s))).then((results) => {
      if (!live) return;
      const all = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
      const classified = classify(all, mandate);
      const next: Catalogs = {};
      SHOP_LIST.forEach((s, i) => { next[s.id] = results[i]!.status === "fulfilled" ? classified.filter((p) => p.merchantId === s.id) : "down"; });
      setCatalogs(next);
    });
    return () => { live = false; };
  }, [mandate]);

  const all = useMemo(() => Object.values(catalogs).flatMap((c) => (Array.isArray(c) ? c : [])), [catalogs]);
  const lines = all.filter((p) => (qty[p.sku] ?? 0) > 0).map((p) => ({ product: p, quantity: qty[p.sku]! }));
  const total = lines.reduce((s, l) => s + l.product.priceTetri * l.quantity, 0);
  const perShop = SHOP_LIST.map((s) => ({ id: s.id, sum: lines.filter((l) => l.product.merchantId === s.id).reduce((a, l) => a + l.product.priceTetri * l.quantity, 0) })).filter((s) => s.sum > 0);

  function change(sku: string, delta: number) {
    const next = { ...qty, [sku]: Math.max(0, Math.min(MAX_QUANTITY, (qty[sku] ?? 0) + delta)) };
    setQty(next);
    onRequest(composeRequest(all.filter((p) => (next[p.sku] ?? 0) > 0).map((p) => ({ product: p, quantity: next[p.sku]! }))));
  }

  const current = catalogs[shopId];
  const shown = Array.isArray(current) ? current.filter((p) => p.why === "ok") : [];
  const hidden = Array.isArray(current) ? current.length - shown.length : 0;

  return (
    <section className="cartpick" aria-labelledby="pick-title">
      <div className="row between">
        <h2 id="pick-title">{t(CART.pickShop)}</h2>
        <span className="chip chip-idle">{t(CART.oneTime)}</span>
      </div>

      <ul className="shoprows">
        {SHOP_LIST.map((s) => {
          const allowed = shopAllowed(mandate, s);
          const c = catalogs[s.id];
          return (
            <li key={s.id}>
              <button type="button" className="shoprow" aria-pressed={shopId === s.id} disabled={!allowed} onClick={() => setShopId(s.id)}>
                <span className="shoprow-name">{shopName(s.id)}</span>
                <span className="shoprow-meta muted small">
                  {s.category} · <b lang="en">{t(CART.mock)}</b> · {!allowed ? t(CART.notAllowed) : c === "down" ? t(CART.offline) : c ? t(CART.open) : t(CART.loadingCatalog)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {current === "down" ? <Notice tone="wait">{t(CART.offline)}</Notice> : null}
      {shown.length ? (
        <ul className="products" aria-label={t(CART.products)}>
          {shown.map((p) => {
            const n = qty[p.sku] ?? 0;
            return (
              <li key={p.sku} className="product">
                <span className="product-name">{p.name}</span>
                <b className="product-price">{formatGel(p.priceTetri)}</b>
                <span className="stepper" role="group" aria-label={`${p.name}: ${t(CART.qty)}`}>
                  <button type="button" className="btn btn-quiet" aria-label={t(CART.less(n))} disabled={disabled || n === 0} onClick={() => change(p.sku, -1)}>−</button>
                  <output aria-live="polite">{n}</output>
                  <button type="button" className="btn btn-quiet" aria-label={t(CART.more(n))} disabled={disabled || n >= MAX_QUANTITY} onClick={() => change(p.sku, 1)}>+</button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {hidden ? <p className="muted small">{hidden} {t(CART.hiddenCount)}</p> : null}

      <div className="cartsum">
        <h3>{t(CART.cart)}</h3>
        {lines.length ? (
          <ul>
            {lines.map((l) => (
              <li key={l.product.sku}><span>{l.quantity} × {l.product.name}</span><b>{formatGel(l.quantity * l.product.priceTetri)}</b></li>
            ))}
          </ul>
        ) : <p className="muted small">{t(CART.emptyCart)}</p>}
        <dl className="cartfacts">
          <div className="cartfacts-total"><dt>{t(CART.total)}</dt><dd>{formatGel(total)}</dd></div>
          {remainingTetri !== undefined ? <div><dt>{t(CART.remaining)}</dt><dd>{formatGel(remainingTetri)}</dd></div> : null}
          <div><dt>{t(CART.stepAbove)}</dt><dd>{formatGel(mandate.stepUpAboveTetri)}</dd></div>
        </dl>
        {remainingTetri !== undefined && total > remainingTetri ? <Notice tone="no">{t(CART.overBudget)}</Notice> : null}
        {perShop.filter((s) => s.sum > mandate.stepUpAboveTetri).map((s) => (
          <Notice key={s.id} tone="wait">{shopName(s.id)} ({formatGel(s.sum)}) {t(CART.needsApproval)}</Notice>
        ))}
        {mandate.maxPerPaymentTetri !== undefined ? perShop.filter((s) => s.sum > mandate.maxPerPaymentTetri!).map((s) => (
          <Notice key={s.id} tone="no">{shopName(s.id)} ({formatGel(s.sum)}) {t(CART.overPayment)} ({formatGel(mandate.maxPerPaymentTetri!)})</Notice>
        )) : null}
        <p className="muted small">{t(CART.recurring)}</p>
        <p className="muted small">{t(CART.gatewayDecides)}</p>
      </div>
    </section>
  );
}
