function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeEntities(str) {
  return String(str)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&rsquo;/g, "’")
    .replace(/&lsquo;/g, "‘")
    .replace(/&ldquo;/g, "“")
    .replace(/&rdquo;/g, "”")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&hellip;/g, "…");
}

async function sendToMatt(env, { subject, text, html, cleanName, cleanEmail }) {
  if (!env.EMAIL) {
    throw new Error("Email service binding not configured.");
  }
  const baseMessage = {
    from: { email: "shout@mattbriselli.com", name: "mattbriselli.com" },
    subject,
    text,
    html,
    ...(cleanEmail ? { replyTo: cleanName ? { email: cleanEmail, name: cleanName } : cleanEmail } : {})
  };
  try {
    await env.EMAIL.send({ ...baseMessage, to: "shout@mattbriselli.com" });
  } catch {
    await env.EMAIL.send({ ...baseMessage, to: "mattbriselli@gmail.com" });
  }
}

async function handleDirectContact(request, env) {
  let message = "";
  let name = "";
  let email = "";
  let honeypot = "";

  const contentType = request.headers.get("content-type") || "";
  try {
    if (contentType.includes("application/json")) {
      const body = await request.json();
      message = String(body.message || "").trim();
      name = String(body.name || "").trim();
      email = String(body.email || "").trim();
      honeypot = String(body.website || "").trim();
    } else {
      const form = await request.formData();
      message = String(form.get("message") || "").trim();
      name = String(form.get("name") || "").trim();
      email = String(form.get("email") || "").trim();
      honeypot = String(form.get("website") || "").trim();
    }
  } catch {
    return Response.json({ ok: false, error: "Invalid request payload." }, { status: 400 });
  }

  if (honeypot) return Response.json({ ok: true });

  if (!message || message.length < 2 || message.length > 4000) {
    return Response.json(
      { ok: false, error: "Please write a message (2–4,000 characters)." },
      { status: 400 }
    );
  }

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json(
      { ok: false, error: "Please enter a valid email address or leave it blank." },
      { status: 400 }
    );
  }

  const cleanName = name.slice(0, 100);
  const cleanEmail = email.slice(0, 120);
  const cfCity = request.cf?.city ? `${request.cf.city}, ${request.cf.country || ""}` : (request.cf?.country || "Unknown");
  const senderLine = cleanName && cleanEmail ? `${cleanName} <${cleanEmail}>` : cleanName || cleanEmail || "Anonymous visitor";
  const subject = `✉️ Message via mattbriselli.com${cleanName ? ` from ${cleanName}` : ""}`;

  const text = [
    "New direct message from mattbriselli.com",
    "----------------------------------------",
    `From:       ${senderLine}`,
    `Approx Geo: ${cfCity}`,
    `Submitted:  ${new Date().toISOString()}`,
    "",
    message
  ].join("\n");

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #181715; max-width: 580px; line-height: 1.6;">
      <p style="font-family: monospace; font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: #9e3b24; margin: 0 0 10px;">
        mattbriselli.com · Direct Message
      </p>
      <p style="margin: 0 0 6px;"><strong>From:</strong> ${escapeHtml(senderLine)}</p>
      <p style="margin: 0 0 16px; color: #69655c; font-size: 13px;"><strong>Visitor region:</strong> ${escapeHtml(cfCity)}</p>
      <div style="padding: 14px 16px; background: #f2efe9; border-left: 3px solid #9e3b24; border-radius: 4px; white-space: pre-wrap;">${escapeHtml(message)}</div>
    </div>
  `.trim();

  try {
    await sendToMatt(env, { subject, text, html, cleanName, cleanEmail });
  } catch {
    return Response.json({ ok: false, error: "Could not send message right now. Please try again shortly." }, { status: 502 });
  }

  if (contentType.includes("application/json")) return Response.json({ ok: true });
  return Response.redirect(new URL("/#contact", request.url).toString(), 303);
}

async function handleLiveLetterboxd() {
  try {
    const res = await fetch("https://letterboxd.com/brslli/rss/", {
      headers: { "User-Agent": "mattbriselli.com-worker/1.0" },
      cf: { cacheTtl: 1800, cacheEverything: true }
    });
    if (!res.ok) return Response.json({ ok: false }, { status: 502 });
    const xml = await res.text();
    const getTag = (b, t) => {
      const m = b.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${t}>`));
      return m ? m[1].trim() : "";
    };
    const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
    const reviews = [];
    for (const item of items) {
      const guid = getTag(item, "guid");
      if (!guid.startsWith("letterboxd-review-") && !guid.startsWith("letterboxd-watch-")) continue;
      const filmTitle = decodeEntities(getTag(item, "letterboxd:filmTitle"));
      const filmYear = getTag(item, "letterboxd:filmYear");
      const ratingRaw = getTag(item, "letterboxd:memberRating");
      const rating = ratingRaw ? Number(ratingRaw) : null;
      const liked = getTag(item, "letterboxd:memberLike") === "Yes";
      const rewatch = getTag(item, "letterboxd:rewatch") === "Yes";
      const watchedDate = getTag(item, "letterboxd:watchedDate");
      const link = getTag(item, "link");
      const descCdata = item.match(/<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/)?.[1] || getTag(item, "description");
      const poster = descCdata.match(/<img[^>]+src="([^"]+)"/)?.[1] || "";
      const bodyHtml = descCdata.replace(/<p>\s*<img[^>]*>\s*<\/p>/i, "").trim();
      const paragraphs = [...bodyHtml.matchAll(/<p>([\s\S]*?)<\/p>/gi)]
        .map((m) => decodeEntities(m[1].replace(/<[^>]+>/g, "").trim()))
        .filter((p) => p && !/^Watched on /i.test(p));
      if (!filmTitle || !paragraphs.length) continue;
      reviews.push({ id: guid, filmTitle, filmYear, rating, liked, rewatch, watchedDate, link, poster, paragraphs });
    }
    return Response.json(
      { ok: true, reviews },
      { headers: { "Cache-Control": "public, max-age=900, s-maxage=1800" } }
    );
  } catch {
    return Response.json({ ok: false }, { status: 502 });
  }
}

async function handleLbPoster(url) {
  const id = (url.searchParams.get("id") || "").trim();
  const title = (url.searchParams.get("title") || "").trim();
  const year = (url.searchParams.get("year") || "").trim();

  if (id && !/^[A-Za-z0-9]{2,12}$/.test(id)) {
    return Response.json({ ok: false }, { status: 400 });
  }
  if (!id && !title) {
    return Response.json({ ok: false }, { status: 400 });
  }

  let poster = "";

  // 1. Try canonical Letterboxd boxd.it film JSON-LD poster
  if (id) {
    try {
      const lbRes = await fetch(`https://boxd.it/${encodeURIComponent(id)}`, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml"
        },
        cf: { cacheTtl: 2592000, cacheEverything: true }
      });
      if (lbRes.ok) {
        const html = await lbRes.text();
        const imgMatch = html.match(/"image"\s*:\s*"(https:\/\/a\.ltrbxd\.com\/[^"]+)"/);
        if (imgMatch) poster = imgMatch[1];
      }
    } catch {
      // Fall through to Apple iTunes catalog fallback
    }
  }

  // 2. Fallback to Apple iTunes Movie / TV catalog high-res 2:3 artwork
  if (!poster && title) {
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const targetNorm = norm(title);
    const targetYear = Number(year) || 0;

    for (const queryUrl of [
      `https://itunes.apple.com/search?term=${encodeURIComponent(`${title} ${year}`.trim())}&media=movie&entity=movie&limit=6`,
      `https://itunes.apple.com/search?term=${encodeURIComponent(title)}&media=tvShow&entity=tvSeason&limit=4`
    ]) {
      if (poster) break;
      try {
        const itRes = await fetch(queryUrl, { cf: { cacheTtl: 2592000, cacheEverything: true } });
        if (!itRes.ok) continue;
        const data = await itRes.json();
        const results = Array.isArray(data.results) ? data.results : [];
        let best = null;
        let bestScore = -1;
        for (const item of results) {
          const itemTitle = item.trackName || item.collectionName || "";
          const itemNorm = norm(itemTitle.replace(/\s*\(.*?\)\s*$/, ""));
          const relYear = item.releaseDate ? Number(item.releaseDate.slice(0, 4)) : 0;
          let score = 0;
          if (itemNorm === targetNorm) score += 10;
          else if (itemNorm.includes(targetNorm) || targetNorm.includes(itemNorm)) score += 5;
          if (targetYear && relYear) {
            const diff = Math.abs(targetYear - relYear);
            if (diff === 0) score += 6;
            else if (diff === 1) score += 4;
            else if (diff <= 2) score += 1;
          }
          if (score > bestScore && item.artworkUrl100) {
            bestScore = score;
            best = item;
          }
        }
        if (best && bestScore >= 6) {
          poster = best.artworkUrl100.replace(/100x100bb\.jpg$/, "600x900bb.jpg");
        }
      } catch {
        // ignore
      }
    }
  }

  return Response.json(
    { ok: Boolean(poster), poster },
    {
      headers: {
        "Cache-Control": poster
          ? "public, max-age=2592000, s-maxage=2592000, immutable"
          : "public, max-age=3600, s-maxage=3600"
      }
    }
  );
}

function arrayBufferToBase64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function handleInboundSpamEmail(message, env) {
  const fallbackDest = "mattbriselli@gmail.com";
  const maxWebhookBytes = 18 * 1024 * 1024;

  if (!env.SPAM_WEBHOOK_URL || !env.SPAM_WEBHOOK_SECRET || message.rawSize > maxWebhookBytes) {
    await message.forward(
      fallbackDest,
      new Headers({ "X-Spam-Sink": "spam@mattbriselli.com" })
    );
    return;
  }

  const rawBuf = await new Response(message.raw).arrayBuffer();
  try {
    const res = await fetch(env.SPAM_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "follow",
      body: JSON.stringify({
        secret: env.SPAM_WEBHOOK_SECRET,
        from: message.from,
        to: message.to,
        subject: message.headers.get("subject") || "",
        raw: arrayBufferToBase64Url(rawBuf)
      })
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok) {
      return;
    }
    throw new Error(data?.error || `Spam webhook HTTP ${res.status}`);
  } catch (err) {
    try {
      await message.forward(
        fallbackDest,
        new Headers({ "X-Spam-Sink": "spam@mattbriselli.com" })
      );
    } catch {
      const subj = message.headers.get("subject") || "(no subject)";
      const rawPreview = new TextDecoder("utf-8", { fatal: false }).decode(rawBuf.slice(0, 32768));
      await env.EMAIL.send({
        from: { email: "shout@mattbriselli.com", name: "spam@mattbriselli.com Fallback" },
        to: fallbackDest,
        subject: `[spam@mattbriselli.com] ${subj}`,
        text: `Fallback delivery from ${message.from} to ${message.to} (${err?.message || "webhook error"}):\n\n${rawPreview}`
      });
    }
  }
}

async function handleNeomattHits(request, env) {
  const headers = {
    "Cache-Control": "no-store, max-age=0",
    "Content-Type": "application/json; charset=utf-8"
  };
  if (!env.NEOMATT_HITS) {
    return Response.json({ ok: false, error: "Counter storage not configured." }, { status: 503, headers });
  }
  const key = "neomatt_total_visits";
  const raw = await env.NEOMATT_HITS.get(key);
  let count = Number.parseInt(raw || "0", 10);
  if (!Number.isFinite(count) || count < 0) count = 0;

  if (request.method === "POST") {
    count += 1;
    await env.NEOMATT_HITS.put(key, String(count));
  }

  return Response.json({ ok: true, count }, { headers });
}

const MAP_PHOTO_SIZES = new Map([
  ["160x120", "w160-h120-p-k-no"],
  ["240x180", "w240-h180-p-k-no"],
  ["320x240", "w320-h240-p-k-no"],
  ["640x360", "w640-h360-p-k-no"],
  ["1000x750", "w1000-h750-p-k-no"]
]);

async function handleMapPhoto(url, ctx) {
  const key = (url.searchParams.get("k") || "").trim();
  if (!/^CI(?:ABIh|HM0og)[A-Za-z0-9_-]{8,64}$/.test(key)) {
    return new Response("Invalid photo key", {
      status: 400,
      headers: { "Cache-Control": "no-store" }
    });
  }

  const w = (url.searchParams.get("w") || "1000").trim();
  const h = (url.searchParams.get("h") || "750").trim();
  const sizeParam = MAP_PHOTO_SIZES.get(`${w}x${h}`) || "w1000-h750-p-k-no";

  const cache = caches.default;
  const cacheKey = new Request(`https://mattbriselli.com/__cache/map-photo-v1/${key}`);
  let baseUrl = "";

  try {
    const cached = await cache.match(cacheKey);
    if (cached && cached.ok) {
      const data = await cached.json();
      if (data && typeof data.baseUrl === "string" && data.baseUrl.startsWith("https://lh3.googleusercontent.com/")) {
        baseUrl = data.baseUrl;
      }
    }
  } catch {
    // ignore cache read error
  }

  if (!baseUrl) {
    const metaUrl =
      "https://www.google.com/maps/photometa/v1?authuser=0&hl=en&gl=us&pb=" +
      `!1m4!1smaps_sv.tactile!11m2!2m1!1b1!2m2!1sen!2sus!3m3!1m2!1e10!2s${encodeURIComponent(key)}` +
      "!4m61!1e1!1e2!1e3!1e4!1e5!1e6!1e8!1e12!1e17!2m1!1e1!4m1!1i48!5m1!1e1!5m1!1e2!6m1!1e1!6m1!1e2" +
      "!9m36!1m3!1e2!2b1!3e2!1m3!1e2!2b0!3e3!1m3!1e3!2b1!3e2!1m3!1e3!2b0!3e3!1m3!1e8!2b0!3e3" +
      "!1m3!1e1!2b0!3e3!1m3!1e4!2b0!3e3!1m3!1e10!2b1!3e2!1m3!1e10!2b0!3e3!11m2!3m1!4b1";

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 6000);
    try {
      const res = await fetch(metaUrl, {
        signal: ac.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Accept: "*/*"
        }
      });
      if (res.ok) {
        const body = await res.text();
        const match = body.match(/https:\/\/lh3\.googleusercontent\.com\/(?:gpms-cs-s|gps-cs|grass-cs)\/[A-Za-z0-9_-]+/);
        if (match) {
          baseUrl = match[0];
          const toCache = new Response(JSON.stringify({ baseUrl }), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=43200"
            }
          });
          if (ctx?.waitUntil) ctx.waitUntil(cache.put(cacheKey, toCache));
          else await cache.put(cacheKey, toCache);
        }
      }
    } catch {
      // fall through to 502
    } finally {
      clearTimeout(timer);
    }
  }

  if (!baseUrl) {
    return new Response("Photo unavailable", {
      status: 502,
      headers: { "Cache-Control": "no-store" }
    });
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: `${baseUrl}=${sizeParam}`,
      "Cache-Control": "public, max-age=21600, s-maxage=43200",
      "Referrer-Policy": "no-referrer"
    }
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isProdHost = url.hostname === "mattbriselli.com" || url.hostname === "www.mattbriselli.com";
    if (
      isProdHost &&
      (url.hostname === "www.mattbriselli.com" ||
        url.protocol === "http:" ||
        url.pathname === "/index.html")
    ) {
      url.protocol = "https:";
      url.hostname = "mattbriselli.com";
      if (url.pathname === "/index.html") url.pathname = "/";
      return Response.redirect(url.toString(), 301);
    }

    if (url.pathname === "/2002" || url.pathname === "/2002.html") {
      url.pathname = "/neomatt";
      return Response.redirect(url.toString(), 301);
    }

    if (url.pathname === "/about" || url.pathname === "/about/" || url.pathname === "/about.html") {
      url.pathname = "/";
      return Response.redirect(url.toString(), 301);
    }

    if (url.pathname === "/api/neomatt-hits") {
      if (request.method === "GET" || request.method === "POST") {
        return handleNeomattHits(request, env);
      }
      if (request.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "Cache-Control": "no-store, max-age=0", "Content-Type": "application/json; charset=utf-8" }
        });
      }
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { Allow: "GET, POST, HEAD, OPTIONS" } });
      }
      return Response.json(
        { ok: false, error: "Method not allowed." },
        { status: 405, headers: { Allow: "GET, POST, HEAD, OPTIONS" } }
      );
    }

    if (url.pathname === "/api/contact") {
      if (request.method === "POST") {
        return handleDirectContact(request, env);
      }
      if (request.method === "GET" || request.method === "HEAD") {
        return Response.redirect(new URL("/#contact", url.origin).toString(), 303);
      }
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { Allow: "POST, OPTIONS" } });
      }
      return Response.json(
        { ok: false, error: "Method not allowed. Use POST." },
        { status: 405, headers: { Allow: "POST, OPTIONS" } }
      );
    }

    if (url.pathname === "/api/letterboxd") {
      if (request.method === "GET" || request.method === "HEAD") {
        const res = await handleLiveLetterboxd();
        return request.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
      }
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { Allow: "GET, HEAD, OPTIONS" } });
      }
      return Response.json(
        { ok: false, error: "Method not allowed." },
        { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } }
      );
    }

    if (url.pathname === "/api/map-photo") {
      if (request.method === "GET" || request.method === "HEAD") {
        const res = await handleMapPhoto(url, ctx);
        return request.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
      }
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { Allow: "GET, HEAD, OPTIONS" } });
      }
      return Response.json(
        { ok: false, error: "Method not allowed." },
        { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } }
      );
    }

    if (url.pathname === "/api/lb-poster") {
      if (request.method === "GET" || request.method === "HEAD") {
        const res = await handleLbPoster(url);
        return request.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
      }
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { Allow: "GET, HEAD, OPTIONS" } });
      }
      return Response.json(
        { ok: false, error: "Method not allowed." },
        { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } }
      );
    }

    // Agent content negotiation on root URL
    const accept = request.headers.get("accept") || "";
    if (url.pathname === "/" && !accept.includes("text/html")) {
      if (accept.includes("text/markdown")) {
        const mdUrl = new URL("/llms.txt", url.origin);
        return env.ASSETS.fetch(new Request(mdUrl, request));
      }
      if (accept.includes("application/json")) {
        const jsonUrl = new URL("/resume.json", url.origin);
        return env.ASSETS.fetch(new Request(jsonUrl, request));
      }
    }

    const assetResponse = await env.ASSETS.fetch(request);
    if (assetResponse.status >= 400) {
      const headers = new Headers(assetResponse.headers);
      headers.set("Cache-Control", "no-store");
      return new Response(assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers
      });
    }
    return assetResponse;
  },

  async email(message, env) {
    return handleInboundSpamEmail(message, env);
  }
};
