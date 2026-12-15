// k6: signed Stripe events at the webhook route, 10% sent twice (Stripe delivers at least once).
// docker run --rm -i -e TARGET=http://host.docker.internal:3000 grafana/k6 run - < loadtest/webhooks.js
import http from 'k6/http';
import crypto from 'k6/crypto';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const TARGET = __ENV.TARGET || 'http://localhost:3000';
const SECRET = __ENV.STRIPE_WEBHOOK_SECRET || 'whsec_local_only';
const RATE = Number(__ENV.RATE || 200);
const duplicates = new Counter('duplicate_deliveries');

export const options = {
  scenarios: { events: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: __ENV.DURATION || '30s', preAllocatedVUs: 50, maxVUs: 200 } },
  thresholds: { http_req_failed: ['rate<0.001'], http_req_duration: ['p(95)<250'] },
};

function send(body) {
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.hmac('sha256', SECRET, `${t}.${body}`, 'hex');
  return http.post(`${TARGET}/api/stripe/webhook`, body, { headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${v1}` } });
}

export default function () {
  const id = `evt_load_${__VU}_${__ITER}_${Date.now()}`;
  // An event type the app stores for audit and does nothing else with: measures the inbox, not the handlers.
  const body = JSON.stringify({ id, object: 'event', type: 'charge.succeeded', api_version: '2026-11-18.endive', created: Math.floor(Date.now() / 1000), data: { object: { id: `ch_${id}`, object: 'charge' } } });
  const r = send(body);
  check(r, { 'stored or duplicate': (x) => x.status === 200 });
  if (Math.random() < 0.1) {
    const again = send(body);
    duplicates.add(1);
    check(again, { 'duplicate dropped': (x) => x.status === 200 && x.body === 'duplicate' });
  }
}
