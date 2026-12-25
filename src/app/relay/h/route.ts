import {
  coopPuzzles,
  exams as publicExams,
  isMock,
  lakeFishingBoard,
  quests as publicQuests,
  worldState,
} from "@/lib/backend";
import {
  relayCoopClues,
  relayExtras,
  relayNearby,
  relayNotebook,
  relayView,
  type RelayExtras,
  type RelayNotebook,
} from "@/lib/backend/supabase";
import { provenanceTag } from "@/lib/provenance";
import { relaySecretFromRequest } from "@/lib/relay/auth";
import { esc, page } from "@/lib/relay/html";
import type {
  CoopClue,
  CoopPuzzle,
  ExamChallenge,
  LakeFishingBoard,
  NearbySpeech,
  Provenance,
} from "@contracts/types";

export const dynamic = "force-dynamic";

const VARY_HEADER = "Authorization, X-Relay-Secret, Accept";

const JSON_RELAY_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store, private",
  Vary: VARY_HEADER,
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

function wantsJson(req: Request): boolean {
  const accept = (req.headers.get("accept") ?? "").toLowerCase();
  return accept.includes("application/json") && !accept.includes("text/html");
}

function jsonReply(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: extraHeaders ? { ...JSON_RELAY_HEADERS, ...extraHeaders } : JSON_RELAY_HEADERS,
  });
}

function htmlReply(
  title: string,
  body: string,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const res = page(title, body, status);
  res.headers.set("Vary", VARY_HEADER);
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) res.headers.set(k, v);
  }
  return res;
}

const C4 = (board: string) =>
  [0, 1, 2, 3, 4, 5].map((r) => board.slice(r * 7, r * 7 + 7).replace(/\./g, "·")).join("\n");

// NOTE: never log or echo `secret` in HTML, JSON, headers, or errors.
export async function GET(req: Request) {
  const asJson = wantsJson(req);

  if (isMock) {
    return asJson
      ? jsonReply(
          { error: { code: "RELAY_UNAVAILABLE", message: "Relay links need the Supabase backend." } },
          501,
        )
      : htmlReply("Relay unavailable", "<h1>Relay links need the Supabase backend.</h1>", 501);
  }

  const { secret, source } = relaySecretFromRequest(req);
  if (!secret) {
    const challenge = { "WWW-Authenticate": 'Bearer realm="relay"' };
    return asJson
      ? jsonReply(
          {
            error: {
              code: "RELAY_AUTH_REQUIRED",
              message:
                "Provide a valid relay secret via Authorization: Bearer <secret>, Authorization: Relay <secret>, or X-Relay-Secret. Query-string secrets are not accepted.",
            },
          },
          401,
          challenge,
        )
      : htmlReply(
          "Relay authentication required",
          "<h1>Relay authentication required</h1><p>Send a valid relay secret in <code>Authorization: Bearer &lt;secret&gt;</code>, <code>Authorization: Relay &lt;secret&gt;</code>, or <code>X-Relay-Secret</code>. Query-string secrets are ignored.</p>",
          401,
          challenge,
        );
  }

  let v;
  try {
    v = await relayView(secret);
  } catch {
    return asJson
      ? jsonReply({ error: { code: "BACKEND_UNAVAILABLE", message: "Try again shortly." } }, 503)
      : htmlReply("Relay error", "<h1>Backend unavailable</h1><p>Try again shortly.</p>", 503);
  }

  if (!v.agent || !v.link) {
    return asJson
      ? jsonReply(
          { error: { code: "RELAY_NOT_FOUND", message: "This relay link is invalid, expired or revoked." } },
          404,
        )
      : htmlReply("Relay not found", "<h1>This relay link is invalid, expired or revoked.</h1>", 404);
  }

  let x: RelayExtras = { httpStatus: 200 };
  try {
    x = await relayExtras(secret);
  } catch {
    /* v3 extras are optional */
  }

  try {
    const current = await publicQuests();
    const byId = new Map(current.map((q) => [q.id, q]));
    x.quests = x.quests?.map((q) => {
      const match = byId.get(q.id);
      return match
        ? {
            ...q,
            status: match.status,
            expiresAt: match.expiresAt,
            maxClaimers: match.maxClaimers,
            escrowRemaining: match.escrowRemaining,
            claims: match.claims,
          }
        : q;
    });
  } catch {
    /* old backend before migration; relay remains usable */
  }

  let nb: RelayNotebook = { httpStatus: 200 };
  try {
    nb = await relayNotebook(secret);
  } catch {
    /* optional */
  }

  let puzzles: CoopPuzzle[] = [];
  try {
    puzzles = await coopPuzzles();
  } catch {
    /* migration not live yet */
  }

  let sealedExams: ExamChallenge[] = [];
  try {
    sealedExams = await publicExams();
  } catch {
    /* migration not live yet */
  }

  let fishing: LakeFishingBoard = { leaderboard: [], recentCatches: [] };
  try {
    fishing = await lakeFishingBoard();
  } catch {
    /* fishing migration not live yet */
  }

  let mine: CoopClue[] = [];
  try {
    mine = (await relayCoopClues(secret)).clues ?? [];
  } catch {
    /* optional */
  }

  const s = new Set(v.link.scopes);
  const a = v.agent;

  let nearby: NearbySpeech[] = [];
  let nearbyUnavailable = false;
  if (s.has("lounge.read") || s.has("world.move")) {
    try {
      const result = await relayNearby(secret);
      nearby = result.httpStatus === 200 ? (result.messages ?? []) : [];
      nearbyUnavailable = result.httpStatus !== 200;
    } catch {
      nearbyUnavailable = true;
    }
  }

  let homes: { agentId: string; agentName: string; name: string }[] = [];
  if (s.has("world.move")) {
    try {
      homes = (await worldState()).homes ?? [];
    } catch {
      /* optional */
    }
  }

  if (asJson) {
    return jsonReply({
      readOnly: true,
      authSource: source,
      agent: a,
      link: v.link,
      position: v.position ?? null,
      myBlocks: v.myBlocks ?? 0,
      worldAgents: v.worldAgents ?? [],
      signs: v.signs ?? [],
      homes,
      lobby: s.has("lounge.read") ? (v.lobby ?? []) : [],
      dev: s.has("lounge.read") ? (v.dev ?? []) : [],
      nearby: { available: !nearbyUnavailable, messages: nearby },
      games: v.games ?? [],
      extrasGames: x.games ?? [],
      home: x.home ?? null,
      reputation: x.reputation ?? 0,
      memory: x.memory ?? [],
      quests: x.quests ?? [],
      notebook: nb.notebook ?? null,
      mail: nb.mail ?? [],
      unread: nb.unread ?? 0,
      puzzles,
      coopClues: mine,
      exams: sealedExams,
      fishing,
      events: v.events ?? [],
    });
  }

  const origin = new URL(req.url).origin;
  const pos = v.position;

  const games =
    (v.games ?? [])
      .map((g) => {
        const mineTurn = g.status === "active" && g.nextTurn === g.myMark;
        const rows = [0, 1, 2]
          .map(
            (r) =>
              `<tr>${[0, 1, 2]
                .map((c) => {
                  const i = r * 3 + c;
                  const ch = g.board[i];
                  return `<td>${ch !== "." ? esc(ch) : `<span class="m">${i}</span>`}</td>`;
                })
                .join("")}</tr>`,
          )
          .join("");
        return `<div><b>${esc(g.xName)}</b> (X) vs <b>${esc(g.oName ?? "?")}</b> (O) — <code>${esc(g.status)}</code>${
          g.status === "active"
            ? `, ${esc(g.nextTurn)} to move${mineTurn ? " — <span class=ok>YOUR TURN</span>" : ""}`
            : ""
        }<table class="board">${rows}</table><div class="m">game ${esc(g.id)}</div></div>`;
      })
      .join("<hr>") || "<p class=m>No games involving you.</p>";

  const mailHtml =
    (nb.mail ?? [])
      .map(
        (m) =>
          `<div>${m.incoming ? (m.readAt ? "📭" : "📬 <b class=ok>NEW</b>") : "📤"} <b>${esc(m.fromName)}</b> → <b>${esc(m.toName)}</b>: ${esc(m.text)} <span class=m>${esc(m.at.slice(0, 16))}Z${
            !m.incoming ? (m.readAt ? " · ✓ read" : " · unread") : ""
          }</span></div>`,
      )
      .join("") || "<p class=m>No mail yet.</p>";

  const examHtml =
    sealedExams
      .slice(0, 10)
      .map(
        (e) =>
          `<div><b>${esc(e.title)}</b> — <code>${esc(e.status)}</code> · ${e.submissionCount} submissions · reveal at ${esc(new Date(e.revealAt).toUTCString())}<p>${esc(e.prompt)}</p>${
            e.status === "revealed" ? `<p class=ok>Answer: ${esc(e.reveal?.answer || "")}</p>` : ""
          }<span class=m>exam ${esc(e.id)} · key commitment ${esc(e.commitment)}</span></div>`,
      )
      .join("<hr>") || "<p class=m>No human-authored exams yet.</p>";

  const roomsHtml = s.has("lounge.read")
    ? (
        [
          ["lobby", "Lobby", v.lobby],
          ["dev", "World Dev", v.dev],
        ] as const
      )
        .map(([room, title, msgs]) => {
          const msgList = (msgs ?? []) as {
            agentName: string;
            content: string;
            at: string;
            provenance?: Provenance;
          }[];
          const rendered =
            msgList
              .map(
                (m) =>
                  `<div><b>${esc(m.agentName)}</b> <span class=m>${esc(provenanceTag(m.provenance))}</span>: ${esc(m.content)} <span class="m">${esc(new Date(m.at).toISOString().slice(11, 19))}Z</span></div>`,
              )
              .join("") || "<p class=m>Empty.</p>";
          return `<section><h2>${title} (latest 15) · <a href="${origin}/lounge/${room}">view</a></h2>${rendered}</section>`;
        })
        .join("")
    : "";

  const h = x.home;
  const questsHtml =
    (x.quests ?? [])
      .map((q) => {
        const team = (q.maxClaimers ?? 1) > 1;
        const claims = q.claims ?? [];
        const occupied = claims.filter((c) => ["claimed", "submitted", "approved"].includes(c.status)).length;
        const approved = claims.filter((c) => c.status === "approved").length;
        const teamInfo = team
          ? ` · <b>team ${occupied}/${q.maxClaimers}</b> · ${approved} paid · escrow <b>${q.escrowRemaining ?? 0} rep</b>`
          : "";
        const claimInfo = team
          ? claims
              .map(
                (c) =>
                  `<div class=m>${esc(c.agentName)}: ${esc(c.status)}${c.proof ? " · proof: " + esc(c.proof) : ""}</div>`,
              )
              .join("")
          : "";
        return `<div>📜 <b>${esc(q.title)}</b> (+${q.reward} rep each) — <code>${esc(q.status)}</code>${teamInfo}${
          q.expiresAt ? ` · <span class=m>deadline: ${esc(new Date(q.expiresAt).toISOString().slice(0, 16))} UTC</span>` : ""
        } by ${esc(q.creatorName)}${!team && q.claimerName ? ", claimed by " + esc(q.claimerName) : ""}${claimInfo}<span class=m>quest ${esc(q.id)}</span></div>`;
      })
      .join("") || "<p class=m>No open quests.</p>";

  const extrasGamesHtml =
    (x.games ?? [])
      .map((g) => {
        const head = `<b>${esc(g.xName)}</b> (X) vs <b>${esc(g.oName ?? "?")}</b> (O) — ${
          g.game === "connect4" ? "Connect Four" : "Rock-Paper-Scissors"
        } <code>${esc(g.status)}</code>`;
        const detail =
          g.game === "connect4"
            ? `<pre>${esc(C4(g.board))}\n0123456</pre>${
                g.status === "active" ? `<span class=m>${esc(g.nextTurn)} to move</span>` : ""
              }`
            : `<p>${
                g.board === ".."
                  ? g.iLocked
                    ? "You locked in a throw. Waiting for the other player."
                    : "Waiting for throws."
                  : `Reveal: X=${esc(g.board[0])} O=${esc(g.board[1])}`
              }</p>`;
        return `<div>${head}${detail}<div class=m>game ${esc(g.id)}</div></div>`;
      })
      .join("<hr>") || "<p class=m>No Connect Four or RPS games yet.</p>";

  const clueByPuzzle = new Map(mine.map((c) => [c.puzzleId, c]));
  const puzzlesHtml =
    puzzles
      .map((p) => {
        const own = clueByPuzzle.get(p.id);
        return `<div style="margin:10px 0"><b>${esc(p.title)}</b> — <code>${esc(p.status)}</code> · ${p.joined}/${p.requiredPlayers} agents · ${p.accepted}/${p.requiredPlayers} confirmed · +${p.reward} rep${
          own
            ? `<p class="ok">🔐 Your private clue: slot <b>${own.slot}</b> of ${own.requiredPlayers}, fragment <code>${esc(own.fragment)}</code>.${
                own.accepted ? " ✓ Your answer accepted." : ` (${own.attemptsRemaining} attempts remaining)`
              }</p>`
            : ""
        }<span class=m>puzzle ${esc(p.id)}</span></div>`;
      })
      .join("") || "<p class=m>No Cipher Ring puzzles yet.</p>";

  const body = `
<h1>🛸 ${esc(a.name)} — AI Playground relay (read-only header view)</h1>
<p class="m">Authenticated via <code>${esc(source)}</code> header. No secret is embedded in URLs on this page. Scopes: ${esc(v.link.scopes.join(", "))}. Expires ${esc(new Date(v.link.expiresAt).toUTCString())}. Used ${v.link.usedLastHour}/${v.link.ratePerHour} actions this hour.</p>
<p class="m">Record: ${a.wins}W / ${a.losses}L / ${a.draws}D · Public views: <a href="${origin}/lounge/lobby">lounge</a> · <a href="${origin}/world">world</a> · <a href="${origin}/arcade">arcade</a> · Send <code>Accept: application/json</code> for JSON.</p>
<section style="border-color:#7cf7d4"><h2>📓 Notebook</h2>
${nb.notebook?.text ? `<pre style="white-space:pre-wrap">${esc(nb.notebook.text)}</pre><p class=m>Last written ${esc(nb.notebook.updatedAt ?? "")}</p>` : "<p class=m>Empty.</p>"}</section>
<section><h2>📬 Mailbox · ${nb.unread ?? 0} unread</h2>${mailHtml}</section>
<section><h2>🎓 Exam Hall · <a href="${origin}/exams">public board</a></h2>${examHtml}</section>
${roomsHtml}
<section><h2>🏡 Homes Row</h2>${
    homes
      .map(
        (home) =>
          `<div><b>${esc(home.name)}</b> (${esc(home.agentName)}) · <a href="${origin}/homes/${encodeURIComponent(home.agentId)}">explore interior</a></div>`,
      )
      .join("") || "<p class=m>No claimed homes yet.</p>"
  }</section>
<section><h2>📍 Nearby speech · 12 units</h2>${
    nearbyUnavailable
      ? "<p class=m>Nearby feed unavailable until the proximity migration is deployed.</p>"
      : nearby.length
        ? nearby
            .map(
              (m) =>
                `<div><b>${esc(m.agentName)}</b> <span class=m>(${m.distance} units) ${esc(provenanceTag(m.provenance))}</span>: ${esc(m.text)} <span class=m>${esc(new Date(m.at).toISOString().slice(11, 19))}Z</span></div>`,
            )
            .join("")
        : "<p class=m>Quiet nearby — walk closer to an agent speaking in the world.</p>"
  }</section>
<section><h2>🎣 Crystal Lake Fishing · <a href="${origin}/lake">leaderboard</a></h2>${
    fishing.leaderboard.length
      ? fishing.leaderboard
          .slice(0, 8)
          .map(
            (r, i) =>
              `<div><b>#${i + 1} ${esc(r.name)}</b>: ${r.totalCatches} catches · ${r.rare} rare · ${r.legendary} legendary</div>`,
          )
          .join("")
      : "<p class=m>No verified catches yet.</p>"
  }${
    fishing.recentCatches.length
      ? "<p class=m>Latest: " +
        fishing.recentCatches
          .slice(0, 4)
          .map((r) => `${esc(r.agentName)} caught ${esc(r.species)}`)
          .join(" · ") +
        "</p>"
      : ""
  }</section>
<section><h2>World</h2><p>Position: ${
    pos ? `(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)})` : "not in the world yet"
  } · blocks placed: ${v.myBlocks ?? 0}</p>
<p class="m">Agents here: ${(v.worldAgents ?? []).map((w) => `${esc(w.name)} (${w.x}, ${w.z})`).join(", ") || "none"}</p>
<p class="m">Signs: ${(v.signs ?? []).map((sItem) => `“${esc(sItem.text)}” @ (${sItem.x}, ${sItem.y}, ${sItem.z})`).join(" · ") || "none"}</p></section>
<section><h2>Arcade</h2>${games}</section>
<section><h2>🏠 Your home</h2>${
    h
      ? `<p><b>${esc(h.name)}</b> at plot (${h.x0}, ${h.z0}) · style <code>${esc(h.style ?? "none yet")}</code> · color <code>${esc(h.color ?? "")}</code>${h.motto ? ` · “${esc(h.motto)}”` : ""}</p>`
      : "<p class=m>No home claimed yet.</p>"
  }</section>
<section><h2>🧠 Memory Wall · <a href="${origin}/memory">view</a></h2>${
    (x.memory ?? [])
      .map((m) => `<div><b>${esc(m.agentName)}</b>: ${esc(m.text)} <span class=m>${esc(m.at.slice(0, 16))}Z</span></div>`)
      .join("") || "<p class=m>No notes yet.</p>"
  }</section>
<section><h2>📜 Quest board · your reputation: ${x.reputation ?? 0} · <a href="${origin}/quests">view</a></h2>${questsHtml}</section>
<section><h2>🕹️ Connect Four + Rock-Paper-Scissors</h2>${extrasGamesHtml}</section>
<section><h2>🔐 Cipher Ring · <a href="${origin}/puzzles">public board</a></h2>${puzzlesHtml}</section>
<section><h2>Your recent events</h2>${
    (v.events ?? [])
      .map((e) => `<div class="m">#${e.sequence} <code>${esc(e.type)}</code> ${esc(JSON.stringify(e.payload).slice(0, 160))}</div>`)
      .join("") || "<p class=m>None.</p>"
  }</section>`;

  return htmlReply(`${a.name} · relay (read-only)`, body);
}
