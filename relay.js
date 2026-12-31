// HANGOUT RELAY: a meeting point on the internet for the hangout room of UNDERTALE CONNECT TOGETHER,
// DELTARUNE CONNECT TOGETHER and our Roblox game. Everybody connects OUT to it with ordinary web requests, so nobody has to
// open a port, and nobody sees the address of somebody else. It only passes messages on: nothing is written to disk or logged.
// How the messages look: PROTOCOL.md, section 10. Needs nothing but Node: "node relay.js". BeyWolf 2026.
"use strict";

const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ34679"; // no look-alikes, the same as the other room codes (those have 5 or 7, these 6)
const MOST_ROOMS = 60, MOST_GUESTS = 15, MOST_WEBS = 4;
const MOST_WAITING = 32;       // messages kept for somebody who does not come to get them: the oldest go first
const MOST_LINE = 1900;        // one message (1400 bytes as base64)
const MOST_JSON = 60000;       // one question or answer of the Roblox game
const MOST_BODY = 300000;      // one request
const MOST_LISTED = 40, MOST_HOSTS = 200;
const LISTED = 20000;          // a room stays in the public list this long after the host last said so
const HOST_GONE = 20000, GUEST_GONE = 12000, WEB_GONE = 15000, GRACE = 3000;

// env.now() = milliseconds, env.rnd(n) = a whole number from 0 to n - 1 that nobody can guess
function makeRelay(env) {
	const rooms = new Map();
	const buckets = new Map();
	const hosts = new Map();

	// May "key" do this once more? "most" at once, and "perSecond" come back.
	function may(key, most, perSecond) {
		const now = env.now();
		let b = buckets.get(key);
		if (!b) {
			b = { left: most, at: now, most: most, per: perSecond };
			buckets.set(key, b);
		}
		b.left = Math.min(most, b.left + (now - b.at) / 1000 * perSecond);
		b.at = now;
		if (b.left < 1) return false;
		b.left -= 1;
		return true;
	}

	function letters(n) {
		let t = "";
		for (let i = 0; i < n; i++) t += LETTERS[env.rnd(LETTERS.length)];
		return t;
	}

	function sweep() {
		const now = env.now();
		for (const [code, r] of rooms) {
			if (r.closing ? now > r.closing : now - r.seen > HOST_GONE) {
				rooms.delete(code);
				continue;
			}
			for (const [n, g] of r.guests) if (now - g.seen > GUEST_GONE) r.guests.delete(n);
			for (const [id, w] of r.webs) if (now - w.seen > WEB_GONE) r.webs.delete(id);
		}
		for (const [code, h] of hosts) if (now - h.seen > HOST_GONE) hosts.delete(code);
		for (const [key, b] of buckets) if (b.left + (now - b.at) / 1000 * b.per >= b.most) buckets.delete(key);
	}

	function put(queue, line) {
		queue.push(line);
		if (queue.length > MOST_WAITING) queue.shift();
	}

	function take(queue) {
		return queue.length ? queue.splice(0, queue.length).join("\n") + "\n" : "";
	}

	const PACKET = /^g(\d{1,5}) ([A-Za-z0-9+\/]+={0,2})$/;
	const ANSWER = /^w(\d{1,5}) (\{.*\})$/;
	const whole = (v, low, high) => typeof v === "number" && isFinite(v) ? Math.min(high, Math.max(low, Math.round(v))) : low;

	// What a host says about their room for the public list, or null: {} means "take it off".
	function listing(line) {
		let m = null;
		try { m = JSON.parse(line); } catch (e) { return null; }
		if (!m || typeof m !== "object" || typeof m.name !== "string" || (m.game !== 1 && m.game !== 2)) return null;
		const name = m.name.replace(/[^A-Za-z0-9 _.!'-]/g, "").slice(0, 16).trim();
		return { name: name || "A room", game: m.game, players: whole(m.players, 1, 16), most: whole(m.most, 1, 16), at: env.now() };
	}

	function hostLines(r, lines) {
		for (let i = 1; i < lines.length; i++) {
			const l = lines[i];
			let m;
			// The host wants to be found (only who says so is in the list), or not any more: i{}.
			if (l.length <= 300 && l.slice(0, 2) === "i{") r.listing = listing(l.slice(1));
			else if (l.length <= MOST_LINE && (m = PACKET.exec(l))) {
				const g = r.guests.get(Number(m[1]));
				if (g) put(g.queue, "g1 " + m[2]);
			} else if (l.length <= MOST_JSON && (m = ANSWER.exec(l))) {
				for (const w of r.webs.values()) {
					if (w.n === Number(m[1])) {
						// Only the newest is worth something, but a drawing comes seldom: that one stays.
						w.answers = w.answers.filter(a => a.indexOf('"art":"') >= 0).slice(-2);
						w.answers.push(m[2]);
					}
				}
			}
		}
	}

	function guestLines(r, n, lines) {
		for (let i = 1; i < lines.length && i <= MOST_WAITING; i++) {
			const m = lines[i].length <= MOST_LINE && PACKET.exec(lines[i]);
			if (m) {
				r.queue.push("g" + n + " " + m[2]);
				if (r.queue.length > MOST_WAITING * 8) r.queue.shift();
			}
		}
	}

	// Find Game in Roblox: the rooms whose hosts want to be found, the fullest first.
	function open(body, ip) {
		if (!may("list " + ip, 20, 1)) return [429, '{"ok":false,"error":"too often"}'];
		let m = null;
		try { m = JSON.parse(body); } catch (e) { m = null; }
		if (!m || typeof m !== "object" || typeof m.server !== "string" || m.server.length > 64) return [400, '{"ok":false,"error":"server is missing"}'];
		const now = env.now(), out = [];
		for (const [code, r] of rooms) {
			const l = r.listing;
			if (l && !r.closing && now - l.at < LISTED) out.push({ code: code, name: l.name, game: l.game, players: l.players, most: l.most });
		}
		out.sort((a, b) => b.players - a.players);
		return [200, JSON.stringify({ ok: true, rooms: out.slice(0, MOST_LISTED) })];
	}

	// The two mods: lines of text. The first line is what they want, the others are messages.
	function text(body, ip) {
		const lines = body.split("\n");
		const w = lines[0].split(" ");
		const what = w[0], now = env.now();
		if (w[1] !== "1") return "NO VERSION\n";
		if (what === "OPEN") {
			if (!may("open " + ip, 10, 0.1)) return "NO SLOW\n";
			if (rooms.size >= MOST_ROOMS) return "NO FULL\n";
			let code;
			do code = letters(6); while (rooms.has(code));
			const r = { token: letters(20), seen: now, closing: 0, queue: [], guests: new Map(), webs: new Map(), last: 0, listing: null };
			rooms.set(code, r);
			return "OK " + code + " " + r.token + "\n";
		}
		const r = rooms.get(w[2]);
		if (what === "JOIN") {
			if (!may("join " + ip, 20, 0.3)) return "NO SLOW\n";
			if (!r || r.closing) return "NO ROOM\n";
			if (r.guests.size >= MOST_GUESTS || r.last > 60000) return "NO FULL\n";
			const g = { token: letters(20), seen: now, queue: [] };
			r.last += 1;
			r.guests.set(r.last, g);
			return "OK " + w[2] + " " + g.token + "\n";
		}
		if (!r) return "NO ROOM\n";
		if (r.token === w[3]) {
			if (r.closing) return "NO ROOM\n";
			r.seen = now;
			hostLines(r, lines);
			if (what === "BYE") {
				// The guests still get the last messages.
				r.closing = now + GRACE;
				return "OK 0\n";
			}
			let out = "OK " + (r.guests.size + r.webs.size) + "\n" + take(r.queue);
			for (const q of r.webs.values()) {
				for (const a of q.asks) out += "w" + q.n + " " + a + "\n";
				q.asks = [];
			}
			return out;
		}
		for (const [n, g] of r.guests) {
			if (g.token !== w[3]) continue;
			g.seen = now;
			guestLines(r, n, lines);
			if (what === "BYE") {
				r.guests.delete(n);
				return "OK 0\n";
			}
			const out = take(g.queue);
			return (r.closing && out === "") ? "NO ROOM\n" : "OK 1\n" + out;
		}
		return "NO ROOM\n";
	}

	// Our Roblox game: a question as JSON (section 7) with the room code in it. The answer is the newest one of the room: that is
	// the one to the question before, so nobody has to wait here.
	function web(body, ip) {
		const no = (status, error) => [status, JSON.stringify({ ok: false, error: error })];
		let m = null;
		try { m = JSON.parse(body); } catch (e) { m = null; }
		if (!m || typeof m !== "object" || typeof m.server !== "string" || m.server.length > 64 || !Array.isArray(m.players) || m.players.length > 60)
			return no(400, "server or players is missing");
		const r = typeof m.room === "string" ? rooms.get(m.room.toUpperCase()) : undefined;
		if (!r || r.closing) return may("web " + ip, 60, 1) ? no(404, "no room has that code") : no(429, "too often");
		let w = r.webs.get(m.server);
		if (!w) {
			if (r.webs.size >= MOST_WEBS || r.last > 60000) return no(503, "too many servers in that room");
			r.last += 1;
			w = { n: r.last, seen: 0, asks: [], answers: [] };
			r.webs.set(m.server, w);
		}
		w.seen = env.now();
		delete m.room;
		// (Only plain letters: the old games read it byte by byte.)
		const ask = JSON.stringify(m).replace(/[\u007f-\uffff]/g, c => "\\u" + ("000" + c.charCodeAt(0).toString(16)).slice(-4));
		if (ask.length > MOST_JSON) return no(413, "too big");
		w.asks = w.asks.filter(a => a.indexOf('"art":"') >= 0).slice(-2);
		w.asks.push(ask);
		return [200, w.answers.length ? w.answers.shift() : '{"ok":true,"waiting":true,"players":[]}'];
	}

	// PLAYING WITHOUT HAMACHI (TUNNEL.md): two PCs swap a card here (where their router can be reached, and a secret), then they talk
	// directly. Nothing of the game comes through here, and a card is forgotten as soon as its host stops.
	const CARD = /^[UDHA][A-Z34679]{34}$/;
	function meet(body, ip) {
		const w = body.trim().split(" "), now = env.now();
		if (w[1] !== "1") return "NO VERSION\n";
		let h = hosts.get(w[2]);
		if (w[0] === "HOST" && w.length === 6 && /^(UT|DR|HG)$/.test(w[4]) && CARD.test(w[5]) && w[5][0] !== "A") {
			if (w[2] === "-") {
				if (!may("meet " + ip, 10, 0.1)) return "NO SLOW\n";
				if (hosts.size >= MOST_HOSTS) return "NO FULL\n";
				do w[2] = letters(8); while (hosts.has(w[2]));
				h = { token: letters(20), cards: [] };
				hosts.set(w[2], h);
			} else if (!h || h.token !== w[3]) return "NO ROOM\n";
			h.seen = now; h.game = w[4]; h.card = w[5];
			return "OK " + w[2] + " " + h.token + "\n" + take(h.cards);
		}
		if (w[0] === "JOIN" && w.length === 4 && CARD.test(w[3]) && w[3][0] === "A") {
			if (!may("find " + ip, 20, 0.3)) return "NO SLOW\n";
			if (!h) return "NO ROOM\n";
			put(h.cards, w[3]);
			return "OK " + h.game + " " + h.card + "\n";
		}
		if (w[0] === "BYE" && h && h.token === w[3]) {
			hosts.delete(w[2]);
			return "OK 0\n";
		}
		return "NO ROOM\n";
	}
	// Gives [status, kind, text].
	function handle(method, path, body, ip) {
		if (!may("all " + ip, 200, 80)) return [429, "text/plain", "NO SLOW\n"];
		if (method === "GET" && path === "/") return [200, "text/plain", "Hangout relay: " + rooms.size + (rooms.size === 1 ? " room" : " rooms")];
		if (method === "POST" && path === "/ut1") return [200, "text/plain", text(body, ip)];
		if (method === "POST" && path === "/tn1") return [200, "text/plain", meet(body, ip)];
		if (method === "POST" && path === "/ct1") {
			const a = web(body, ip);
			return [a[0], "application/json", a[1]];
		}
		if (method === "POST" && path === "/ct1/rooms") {
			const a = open(body, ip);
			return [a[0], "application/json", a[1]];
		}
		return [404, "text/plain", "not here"];
	}

	return { handle: handle, sweep: sweep };
}

// ---------------------------------------------------------------- the server around it

const http = require("http");
const crypto = require("crypto");
const relay = makeRelay({ now: () => Date.now(), rnd: n => crypto.randomInt(n) });

// Who is asking? Only to stop somebody who asks far too often. Behind a hosting service the last address in the list is the one
// the service saw itself (the others could be made up).
function asker(req) {
	const list = String(req.headers["x-forwarded-for"] || "").split(",");
	return list[list.length - 1].trim() || (req.socket && req.socket.remoteAddress) || "?";
}

const server = http.createServer(function (req, res) {
	function answer(status, kind, t) {
		const b = Buffer.from(t, "utf8");
		res.writeHead(status, { "Content-Type": kind, "Content-Length": b.length, "Cache-Control": "no-store" });
		res.end(b);
	}
	// A web page of somebody else has no business here.
	if (req.headers.origin !== undefined) {
		answer(403, "text/plain", "no");
		req.resume();
		return;
	}
	const parts = [];
	let size = 0;
	req.on("data", function (d) {
		size += d.length;
		if (size <= MOST_BODY) parts.push(d);
		else req.destroy();
	});
	req.on("error", function () {});
	req.on("end", function () {
		if (size > MOST_BODY) return;
		let a;
		try {
			a = relay.handle(req.method, req.url.split("?")[0], Buffer.concat(parts).toString("utf8"), asker(req));
		} catch (e) {
			a = [500, "text/plain", "NO ERROR\n"];
		}
		answer(a[0], a[1], a[2]);
	});
});
server.keepAliveTimeout = 65000;
server.requestTimeout = 20000;
setInterval(relay.sweep, 1000);
server.listen(Number(process.env.PORT) || 6540, "0.0.0.0", function () { console.log("Hangout relay is open"); });
