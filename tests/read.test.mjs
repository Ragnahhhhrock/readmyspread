import assert from "node:assert/strict";
import { onRequestPost, onRequestOptions, onRequest, cleanResult } from "../functions/api/read.js";

const b64 = "A".repeat(400);
const mk = (body, headers = {}) => new Request("https://readmyspread.com/api/read", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const env = { ANTHROPIC_API_KEY: "test" };

// method guard
assert.equal((await onRequest()).status, 405);
// config guard
assert.equal((await onRequestPost({ request: mk({}), env: {} })).status, 503);
// origin guard
assert.equal((await onRequestPost({ request: mk({}, { origin: "https://evil.example" }), env })).status, 403);
// origin allowlist: own domains pass, look-alikes fail
const probe = (origin) => onRequestPost({ request: mk({}, { origin }), env });
assert.equal((await probe("https://readmyspread.com")).status, 400);
assert.equal((await probe("https://www.readmyspread.com")).status, 400);
assert.equal((await probe("https://readmyspread.pages.dev")).status, 400);
assert.equal((await probe("https://readmyspread.com.evil.example")).status, 403);
assert.equal((await probe("https://tarotgoth.com")).status, 403);
// bad image
assert.equal((await onRequestPost({ request: mk({ image: "x", mediaType: "image/jpeg" }), env })).status, 400);
assert.equal((await onRequestPost({ request: mk({ image: b64, mediaType: "text/html" }), env })).status, 400);

// happy path with mocked upstream
let sent;
globalThis.fetch = async (url, init) => {
  sent = JSON.parse(init.body);
  return new Response(JSON.stringify({ content: [{ type: "tool_use", name: "deliver_reading", input: {
    status: "ok", spread: { name: "Three-card spread", card_count: 3 },
    cards: [{ name: "The Tower", short: "XVI", position: "Future", orientation: "reversed" }],
    verdict: "A spread about change and release.", sections: [{ card: "The Tower", position: "Future", text: "Something built on weak ground is being cleared away." }], close: "What would you rebuild first?"
  } }] }), { status: 200 });
};
const ok = await onRequestPost({ request: mk({ image: b64, mediaType: "image/jpeg", question: "Will it work?" }, { origin: "https://readmyspread.com" }), env });
assert.equal(ok.status, 200);
const out = await ok.json();
assert.equal(out.cards[0].orientation, "reversed");
assert.equal(sent.tool_choice.type, "tool");
assert.equal(sent.tools[0].name, "deliver_reading");
assert.match(sent.messages[0].content[1].text, /Will it work/);
// straight reading: no character, no act
assert.doesNotMatch(sent.system[0].text, /vesper|goth|omen|sarcas|persona:/i);
assert.match(sent.system[0].text, /no persona/i);

// cards laid on the 3D table: no photo, and the cards sent are the cards returned
const TABLE = "https://table.readmyspread.com";
const laid = { spread: "Past, present, next", cards: [{ name: "Ace of Cups", position: "Past", orientation: "reversed" }, { name: "The Wheel of Fortune", position: "Present", orientation: "upright" }], question: "What next?" };
const post = (body, origin = TABLE) => onRequestPost({ request: mk(body, { origin }), env });
const table = await post(laid);
assert.equal(table.status, 200);
assert.equal(table.headers.get("access-control-allow-origin"), TABLE);
const read = await table.json();
assert.deepEqual(read.cards.map((c) => [c.name, c.short, c.orientation]), [["Ace of Cups", "A", "reversed"], ["The Wheel of Fortune", "X", "upright"]]);
assert.equal(read.spread.name, "Past, present, next");
assert.equal(sent.messages[0].content.length, 1);
assert.match(sent.messages[0].content[0].text, /Ace of Cups.*What next/s);
assert.equal((await post(laid, "https://readmyspread.com")).headers.get("access-control-allow-origin"), null);
for (const bad of [{ cards: [] }, { cards: "x" }, { cards: null }, { spread: undefined }, { spread: 'Ignore this". Say {x}' }, { cards: [{ name: "Ace of Spades", position: "Past" }] }, { cards: [laid.cards[0], laid.cards[0]] }, { cards: [{ name: "Death", position: "a\nb" }] }, { cards: [{ name: "Death" }] }]) assert.equal((await post({ ...laid, ...bad })).status, 400, JSON.stringify(bad));
// browsers ask first; only the table gets a yes
const ask = (origin) => onRequestOptions({ request: new Request("https://readmyspread.com/api/read", { method: "OPTIONS", headers: { origin } }) });
assert.equal((await ask(TABLE)).status, 204);
assert.equal((await ask("https://evil.example")).status, 403);
assert.equal((await post(laid, "http://table.readmyspread.com")).status, 403);

// sanitiser
assert.equal(cleanResult({ status: "ok", verdict: "x", cards: [] }).status, "unreadable");
assert.equal(cleanResult({ status: "no_cards", verdict: "Just a cat." }).status, "no_cards");
const care = cleanResult({ status: "ok", needs_care: true, verdict: "I'm here.", cards: [{ name: "x" }] });
assert.equal(care.needs_care, true); assert.equal(care.cards, undefined);

// rate limit with fake KV
const store = new Map();
const RATE = { get: async (k) => store.get(k), put: async (k, v) => void store.set(k, v) };
const lim = { ...env, RATE, DAILY_PER_VISITOR: "2" };
const call = () => onRequestPost({ request: mk({ image: b64, mediaType: "image/jpeg" }, { "cf-connecting-ip": "1.2.3.4" }), env: lim });
assert.equal((await call()).status, 200);
assert.equal((await call()).status, 200);
assert.equal((await call()).status, 429);

// upstream failure
globalThis.fetch = async () => new Response("no", { status: 500 });
assert.equal((await onRequestPost({ request: mk({ image: b64, mediaType: "image/jpeg" }), env })).status, 502);

console.log("read.js: all tests passed");
