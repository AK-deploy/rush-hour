// Writes one made-up "busiest hour": 300 read-only requests, minute by minute, with a peak in the middle.
// The same seed always gives the same hour. Usage: node replay/make-hour.mjs <seed> > replay/hour-<seed>.json
const seed = Number(process.argv[2] ?? 1);
const count = Number(process.argv[3] ?? 300);

// A small seeded random number generator (mulberry32), so an hour can be made again exactly.
function rng(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(seed);
const pick = (n) => Math.floor(rand() * n);
const hotArticle = () => `a-${79991 + pick(10)}`;
const someUser = () => `user${1 + pick(20000)}`;
const reader = () => 1 + pick(20000);

// What people open during the rush, and how often.
const PAGES = [
  { page: 'Article list', share: 34, make: () => ({ path: `/api/articles?limit=10&offset=${pick(3) * 10}`, as: rand() < 0.4 ? reader() : null }) },
  { page: 'Tag page', share: 14, make: () => ({ path: `/api/articles?tag=tag${1 + pick(30)}&limit=10`, as: rand() < 0.3 ? reader() : null }) },
  { page: 'Comments', share: 12, make: () => ({ path: `/api/articles/${hotArticle()}/comments`, as: rand() < 0.4 ? reader() : null }) },
  { page: 'Article', share: 10, make: () => ({ path: `/api/articles/${hotArticle()}`, as: rand() < 0.4 ? reader() : null }) },
  { page: 'Your feed', share: 10, make: () => ({ path: '/api/articles/feed?limit=10', as: reader() }) },
  { page: "Author's articles", share: 8, make: () => ({ path: `/api/articles?author=${someUser()}&limit=10`, as: rand() < 0.3 ? reader() : null }) },
  { page: 'Liked articles', share: 6, make: () => ({ path: `/api/articles?favorited=${someUser()}&limit=10`, as: rand() < 0.3 ? reader() : null }) },
  { page: 'Profile', share: 4, make: () => ({ path: `/api/profiles/${someUser()}`, as: rand() < 0.3 ? reader() : null }) },
  { page: 'Tags', share: 2, make: () => ({ path: '/api/tags', as: null }) },
];
const total = PAGES.reduce((sum, p) => sum + p.share, 0);

// Minutes bunch up around the middle of the hour, like a real rush.
const minute = () => {
  const bell = (rand() + rand() + rand()) / 3;
  return Math.min(59, Math.floor(bell * 60));
};

const requests = [];
for (let n = 1; n <= count; n += 1) {
  let roll = rand() * total;
  const chosen = PAGES.find((p) => (roll -= p.share) < 0) ?? PAGES[0];
  requests.push({ n, minute: minute(), page: chosen.page, ...chosen.make() });
}
requests.sort((a, b) => a.minute - b.minute || a.n - b.n);
process.stdout.write(`${JSON.stringify({ seed, made: 'made-up traffic, not a recording of a real app', requests }, null, 1)}\n`);
