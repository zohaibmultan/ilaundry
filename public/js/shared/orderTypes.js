(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    // Node.js / CommonJS
    module.exports = factory();
  } else {
    // Browser global
    root.OrderTypes = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CANONICAL = {
    COUNTER_COUNTER: 'Counter • Counter',
    COUNTER_DELIVERY: 'Counter • Route',
    PICKUP_DELIVERY: 'Route • Route',
    PICKUP_COUNTER: 'Route • Counter'
  };

  const CANONICAL_CODES = {
    COUNTER_COUNTER: 'C • C',
    COUNTER_DELIVERY: 'C • R',
    PICKUP_DELIVERY: 'R • R',
    PICKUP_COUNTER: 'R • C'
  };

  const PICKUP_TYPES = new Set([
    'Route • Route',
    'Route • Counter',
    'R • R',
    'R • C',
    'Route & Route',
    'Route & Counter',
    'Pick-up • Delivery',
    'Pick-up • Counter',
    'Pick-up • Store',
    'Pick-up & Delivery',
    'Pick-up & Counter',
    'Pick-up & Store',
    'Pickup • Delivery',
    'Pickup • Counter',
    'Pickup • Store',
    'Pickup & Delivery',
    'Pickup & Counter',
    'Pickup & Store',
    'Store collection • Store delivery',
    'Store collection • Customer pick-up',
    'Store collection & Store delivery',
    'Store collection & Store pickup',
    'R & R',
    'R & C'
  ]);

  const DELIVERY_TYPES = new Set([
    'Route • Route',
    'Counter • Route',
    'R • R',
    'C • R',
    'Route & Route',
    'Counter & Route',
    'Counter • Delivery',
    'Counter & Delivery',
    'Store • Delivery',
    'Store & Delivery',
    'Pick-up • Delivery',
    'Pick-up & Delivery',
    'Pickup • Delivery',
    'Pickup & Delivery',
    'Customer drop-off • Store delivery',
    'Customer drop-off & Store delivery',
    'Store collection • Store delivery',
    'Store collection & Store delivery',
    'R & R',
    'C & R'
  ]);

  const ROUTE_ROUTE_TYPES = new Set([
    'Route • Route',
    'R • R',
    'Route & Route',
    'Pick-up • Delivery',
    'Pick-up & Delivery',
    'Pickup • Delivery',
    'Pickup & Delivery',
    'Store collection • Store delivery',
    'Store collection & Store delivery',
    'R & R'
  ]);

  const PICKUP_TYPES_LOWER = new Set(Array.from(PICKUP_TYPES, (s) => s.toLowerCase()));
  const DELIVERY_TYPES_LOWER = new Set(Array.from(DELIVERY_TYPES, (s) => s.toLowerCase()));
  const ROUTE_ROUTE_TYPES_LOWER = new Set(Array.from(ROUTE_ROUTE_TYPES, (s) => s.toLowerCase()));

  function normalize(type) {
    if (!type) return '';
    let str = String(type).trim();
    str = str.replace(/\b(Counter|Route)\s*[-]\s*(Counter|Route)\b/gi, (m, a, b) => a + ' • ' + b);
    str = str.replace(/\s*([•&–—]|\s-\s)\s*/g, ' • ');
    str = str.replace(/^([CR])\s*[-•&]\s*([CR])$/i, (m, a, b) => a.toUpperCase() + ' • ' + b.toUpperCase());
    return str;
  }

  function formatDisplay(type) {
    if (!type) return 'Counter • Counter';
    return String(type).trim().replace(/\s*&\s*/g, ' • ');
  }

  function formatCode(code) {
    if (!code) return 'C • C';
    return String(code).trim().replace(/\s*&\s*/g, ' • ');
  }

  function hasPickup(type) {
    const raw = (type || '').toString().trim();
    const norm = normalize(raw);
    return (
      PICKUP_TYPES.has(raw) ||
      PICKUP_TYPES.has(norm) ||
      PICKUP_TYPES_LOWER.has(raw.toLowerCase()) ||
      PICKUP_TYPES_LOWER.has(norm.toLowerCase())
    );
  }

  function hasDelivery(type) {
    const raw = (type || '').toString().trim();
    const norm = normalize(raw);
    return (
      DELIVERY_TYPES.has(raw) ||
      DELIVERY_TYPES.has(norm) ||
      DELIVERY_TYPES_LOWER.has(raw.toLowerCase()) ||
      DELIVERY_TYPES_LOWER.has(norm.toLowerCase())
    );
  }

  function isRouteRoute(type) {
    const raw = (type || '').toString().trim();
    const norm = normalize(raw);
    return (
      ROUTE_ROUTE_TYPES.has(raw) ||
      ROUTE_ROUTE_TYPES.has(norm) ||
      ROUTE_ROUTE_TYPES_LOWER.has(raw.toLowerCase()) ||
      ROUTE_ROUTE_TYPES_LOWER.has(norm.toLowerCase())
    );
  }

  function isCounterCounter(type) {
    const raw = (type || '').toString().trim();
    const t = normalize(raw);
    return t === 'Counter • Counter' || t === 'C • C' || raw === 'Counter & Counter' || raw === 'C & C' || (!hasPickup(raw) && !hasDelivery(raw));
  }

  return {
    CANONICAL,
    CANONICAL_CODES,
    hasPickup,
    hasDelivery,
    isRouteRoute,
    isCounterCounter,
    normalize,
    formatDisplay,
    formatCode
  };
}));
