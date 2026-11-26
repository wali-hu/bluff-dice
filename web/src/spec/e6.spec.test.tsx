/**
 * E6 spec tests, R1..R5 (docs/SPEC.md "E6 rules", approved 2026-11-24). One test per must-succeed / must-fail
 * case, named after its rule. These tests ARE the spec: never edit them to match the code; a wrong test is a spec
 * change and needs the owner's approval.
 *
 * Every test imports the module it needs itself, so a module that does not exist yet fails only its own tests.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { renderToStaticMarkup } from "react-dom/server";
import { encodeAbiParameters, type Address, type Hex } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";

import { decodeGameLogs } from "@/chain/logs";
import { checkBid, BID_RULE_TEXT } from "@/lib/bidRules";
import { ALICE, BOB, gameEventLog } from "@/lib/fixtures";

/* eslint-disable @typescript-eslint/no-explicit-any */

const TABLE = 7n;
const ROUND = 1;
const PLAYERS = [ALICE, BOB] as const;
const LIAR_TX = `0x${"c1".repeat(32)}` as Hex;
const FINALIZE_TX = `0x${"f1".repeat(32)}` as Hex;
const START_TX = `0x${"5a".repeat(32)}` as Hex;
const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

/** Cleartexts as the KMS returns them: one 32-byte word per handle, seat order then die order. */
function cleartexts(values: readonly number[]): Hex {
  return encodeAbiParameters(
    values.map(() => ({ type: "uint256" })),
    values.map((v) => BigInt(v)),
  );
}

interface RoundFixture {
  readonly dice: readonly (readonly number[])[];
  readonly quantity: number;
  readonly face: number;
  readonly caller: Address;
  readonly bidder: Address;
  /** RoundRevealed values; omit `revealed` to stop before the finalize transaction. */
  readonly revealed?: { readonly loser: Address; readonly count: number };
}

function roundLogs(f: RoundFixture) {
  const flat = f.dice.flat();
  const raw = [
    // startGame's own check (paid flags): same event, another transaction. Never the dice.
    gameEventLog(
      "PublicDecryptionVerified",
      { handlesList: [H(90), H(91)], abiEncodedCleartexts: cleartexts([1, 1]) },
      5n,
      START_TX,
    ),
    gameEventLog(
      "LiarCalled",
      {
        tableId: TABLE,
        round: ROUND,
        caller: f.caller,
        bidder: f.bidder,
        quantity: f.quantity,
        face: f.face,
        revealDeadline: 9_999n,
      },
      10n,
      LIAR_TX,
    ),
  ];
  if (f.revealed) {
    raw.push(
      gameEventLog(
        "PublicDecryptionVerified",
        { handlesList: flat.map((_, i) => H(i + 1)), abiEncodedCleartexts: cleartexts(flat) },
        11n,
        FINALIZE_TX,
      ),
      gameEventLog(
        "RoundRevealed",
        {
          tableId: TABLE,
          round: ROUND,
          loser: f.revealed.loser,
          count: f.revealed.count,
          quantity: f.quantity,
          face: f.face,
        },
        11n,
        FINALIZE_TX,
      ),
    );
  }
  return decodeGameLogs(raw as never);
}

async function revealOf(f: RoundFixture) {
  const { revealView } = (await import("@/lib/reveal")) as any;
  return revealView({ logs: roundLogs(f), tableId: TABLE, round: ROUND, players: PLAYERS });
}

const seatName = (who: string | number) => (typeof who === "number" ? `Seat ${who + 1}` : String(who).slice(0, 6));

// Bid 3 × five by BOB, LIAR! by ALICE. Five fives on the table: the bid was true, the caller (ALICE) loses.
const TRUE_ROUND: RoundFixture = {
  dice: [
    [5, 5, 2, 3, 5],
    [5, 1, 5, 6, 4],
  ],
  quantity: 3,
  face: 5,
  caller: ALICE,
  bidder: BOB,
  revealed: { loser: ALICE, count: 5 },
};

// Same bid, two fives on the table: the bid was false, the bidder (BOB) loses.
const FALSE_ROUND: RoundFixture = {
  dice: [
    [5, 1, 2, 3, 4],
    [6, 1, 5, 6, 4],
  ],
  quantity: 3,
  face: 5,
  caller: ALICE,
  bidder: BOB,
  revealed: { loser: BOB, count: 2 },
};

// ---- E6-R1 ---------------------------------------------------------------------------------------------------
describe("E6-R1: reveal and verdict", () => {
  it("E6-R1: verdict sentence when the bid was true", async () => {
    const view = await revealOf(TRUE_ROUND);
    expect(view).toMatchObject({ kind: "revealed", count: 5, bidTrue: true, loser: ALICE });
    expect(view.sentence).toBe("Bid: at least 3 × five. The table had 5 fives. The bid was TRUE: the caller loses.");
    // Every seat's five dice face-up, in seat order then die order, from the finalize transaction's log.
    expect(view.seats.map((s: any) => s.dice.map((d: any) => d.face))).toEqual(TRUE_ROUND.dice);
    expect(view.seats.map((s: any) => s.address)).toEqual([ALICE, BOB]);
  });

  it("E6-R1: verdict sentence when the bid was false", async () => {
    const view = await revealOf(FALSE_ROUND);
    expect(view).toMatchObject({ kind: "revealed", count: 2, bidTrue: false, loser: BOB });
    expect(view.sentence).toBe("Bid: at least 3 × five. The table had 2 fives. The bid was FALSE: the bidder loses.");
  });

  it("E6-R1: bid-face dice highlighted", async () => {
    const view = await revealOf(TRUE_ROUND);
    expect(view.seats[0].dice.map((d: any) => d.lit)).toEqual([true, true, false, false, true]);
    expect(view.seats[1].dice.map((d: any) => d.lit)).toEqual([true, false, true, false, false]);

    const { RevealBoard } = (await import("@/components/RevealBoard")) as any;
    const html = renderToStaticMarkup(<RevealBoard view={view} seatName={seatName} />);
    expect(html.match(/data-lit="true"/g) ?? []).toHaveLength(5);
    expect(html.match(/Die showing/g) ?? []).toHaveLength(10);
    expect(html).toContain("Bid: at least 3 × five. The table had 5 fives. The bid was TRUE: the caller loses.");
  });

  it("E6-R1: singular and plural face words", async () => {
    const { faceWord } = (await import("@/lib/words")) as any;
    const singular = ["one", "two", "three", "four", "five", "six"];
    const plural = ["ones", "twos", "threes", "fours", "fives", "sixes"];
    for (let face = 1; face <= 6; face++) {
      expect(faceWord(face, 1)).toBe(singular[face - 1]);
      expect(faceWord(face, 0)).toBe(plural[face - 1]);
      expect(faceWord(face, 2)).toBe(plural[face - 1]);
    }
    // One die of the bid face on the table: "1 five", and the bid "at least 1 × five".
    const one = await revealOf({
      dice: [
        [5, 1, 1, 1, 1],
        [2, 2, 2, 2, 2],
      ],
      quantity: 1,
      face: 5,
      caller: ALICE,
      bidder: BOB,
      revealed: { loser: ALICE, count: 1 },
    });
    expect(one.sentence).toBe("Bid: at least 1 × five. The table had 1 five. The bid was TRUE: the caller loses.");
    const none = await revealOf({
      dice: [
        [1, 1, 1, 1, 1],
        [2, 2, 2, 2, 2],
      ],
      quantity: 2,
      face: 6,
      caller: ALICE,
      bidder: BOB,
      revealed: { loser: BOB, count: 0 },
    });
    expect(none.sentence).toBe("Bid: at least 2 × six. The table had 0 sixes. The bid was FALSE: the bidder loses.");
  });

  it("E6-R1: mismatch with RoundRevealed shown", async () => {
    // RoundRevealed says 4, the dice say 5.
    const wrongCount = await revealOf({ ...TRUE_ROUND, revealed: { loser: ALICE, count: 4 } });
    expect(wrongCount.kind).toBe("mismatch");
    expect(wrongCount.sentence).toBeUndefined();
    // Count agrees, loser does not (the bid was true, so the caller ALICE must lose, not BOB).
    const wrongLoser = await revealOf({ ...TRUE_ROUND, revealed: { loser: BOB, count: 5 } });
    expect(wrongLoser.kind).toBe("mismatch");

    const { RevealBoard } = (await import("@/components/RevealBoard")) as any;
    const html = renderToStaticMarkup(<RevealBoard view={wrongCount} seatName={seatName} />);
    expect(html.toLowerCase()).toContain("mismatch");
    expect(html).not.toContain("The bid was");
  });

  it("E6-R1: die outside 1..6 is an error", async () => {
    const view = await revealOf({
      ...TRUE_ROUND,
      dice: [
        [5, 5, 2, 3, 7],
        [5, 1, 5, 6, 4],
      ],
      revealed: { loser: ALICE, count: 4 },
    });
    expect(view.kind).toBe("error");
    expect(view.seats).toBeUndefined();
  });

  it("E6-R1: no face-up dice before RoundRevealed", async () => {
    // LiarCalled is out, the finalize transaction is not; the startGame PublicDecryptionVerified is NOT the dice.
    const view = await revealOf({ ...TRUE_ROUND, revealed: undefined });
    expect(view.kind).toBe("pending");
    expect(view.seats).toBeUndefined();
    expect(view.sentence).toBeUndefined();

    const { RevealBoard } = (await import("@/components/RevealBoard")) as any;
    const html = renderToStaticMarkup(<RevealBoard view={view} seatName={seatName} />);
    expect(html).not.toContain("Die showing");
    expect(html).not.toContain("The bid was");
  });

  it("E6-R1: timeout round shows no dice", async () => {
    const { revealView } = (await import("@/lib/reveal")) as any;
    const logs = decodeGameLogs([
      gameEventLog("TurnTimedOut", { tableId: TABLE, round: ROUND, loser: BOB }, 12n),
    ] as never);
    const view = revealView({ logs, tableId: TABLE, round: ROUND, players: PLAYERS });
    expect(view.kind).toBe("timeout");
    expect(view.text).toBe("No reveal: the turn timed out, so these dice stay encrypted forever.");
    expect(view.seats).toBeUndefined();

    const { RevealBoard } = (await import("@/components/RevealBoard")) as any;
    const html = renderToStaticMarkup(<RevealBoard view={view} seatName={seatName} />);
    expect(html).toContain("No reveal: the turn timed out, so these dice stay encrypted forever.");
    expect(html).not.toContain("Die showing");
  });
});

// ---- E6-R2 ---------------------------------------------------------------------------------------------------
describe("E6-R2: bid sentences", () => {
  it("E6-R2: bid sentence with total dice", async () => {
    const { bidSentence } = (await import("@/lib/words")) as any;
    expect(bidSentence({ quantity: 3, face: 5, playerCount: 2 })).toBe(
      "At least 3 dice showing five among all 10 dice.",
    );
    expect(bidSentence({ quantity: 10, face: 6, playerCount: 2 })).toBe(
      "At least 10 dice showing six among all 10 dice.",
    );
  });

  it("E6-R2: one die singular", async () => {
    const { bidSentence } = (await import("@/lib/words")) as any;
    expect(bidSentence({ quantity: 1, face: 1, playerCount: 2 })).toBe("At least 1 die showing one among all 10 dice.");
    expect(bidSentence({ quantity: 2, face: 1, playerCount: 2 })).toBe(
      "At least 2 dice showing one among all 10 dice.",
    );
  });

  it("E6-R2: total follows player count", async () => {
    const { bidSentence } = (await import("@/lib/words")) as any;
    expect(bidSentence({ quantity: 3, face: 4, playerCount: 3 })).toBe(
      "At least 3 dice showing four among all 15 dice.",
    );
    expect(bidSentence({ quantity: 3, face: 4, playerCount: 4 })).toBe(
      "At least 3 dice showing four among all 20 dice.",
    );

    // Wired into the bid history: the total is this table's player count, not anything else.
    const { BidHistory } = (await import("@/components/BidHistory")) as any;
    const view = {
      kind: "full",
      bids: [{ bidder: BOB, quantity: 3, face: 4, blockNumber: 1n, txHash: LIAR_TX, logIndex: 0 }],
    };
    const html = renderToStaticMarkup(<BidHistory view={view} seatName={seatName} playerCount={3} />);
    expect(html).toContain("At least 3 dice showing four among all 15 dice.");
  });
});

// ---- E6-R3 ---------------------------------------------------------------------------------------------------
describe("E6-R3: picker helper", () => {
  const OWN = [5, 5, 2, 3, 1];

  it("E6-R3: helper counts own dice of the selected face", async () => {
    const { pickerHelper } = (await import("@/lib/words")) as any;
    expect(pickerHelper({ playerCount: 2, face: 5, ownFaces: OWN, seated: true })).toEqual({
      total: "10 dice on the table.",
      hold: "You hold 2 fives.",
    });

    const { PickerHelp } = (await import("@/components/PickerHelp")) as any;
    const html = renderToStaticMarkup(<PickerHelp playerCount={2} quantity={3} face={5} ownFaces={OWN} seated />);
    expect(html).toContain(BID_RULE_TEXT);
    expect(html).toContain("At least 3 dice showing five among all 10 dice.");
    expect(html).toContain("10 dice on the table.");
    expect(html).toContain("You hold 2 fives.");
  });

  it("E6-R3: helper follows the selected face", async () => {
    const { pickerHelper } = (await import("@/lib/words")) as any;
    const hold = (face: number) => pickerHelper({ playerCount: 2, face, ownFaces: OWN, seated: true }).hold;
    expect(hold(5)).toBe("You hold 2 fives.");
    expect(hold(2)).toBe("You hold 1 two.");
    expect(hold(6)).toBe("You hold 0 sixes.");
    expect(pickerHelper({ playerCount: 4, face: 1, ownFaces: OWN, seated: true }).total).toBe("20 dice on the table.");
  });

  it("E6-R3: no count before own dice are decrypted", async () => {
    const { pickerHelper } = (await import("@/lib/words")) as any;
    const out = pickerHelper({ playerCount: 2, face: 5, ownFaces: null, seated: true });
    expect(out.hold).toBe("Unlock to see how many you hold");
    expect(out.hold).not.toMatch(/\d/);

    const { PickerHelp } = (await import("@/components/PickerHelp")) as any;
    const html = renderToStaticMarkup(<PickerHelp playerCount={2} quantity={3} face={5} ownFaces={null} seated />);
    expect(html).toContain("Unlock to see how many you hold");
    expect(html).not.toContain("You hold");
  });

  it("E6-R3: spectator has no helper count", async () => {
    const { pickerHelper } = (await import("@/lib/words")) as any;
    for (const ownFaces of [null, OWN]) {
      const out = pickerHelper({ playerCount: 2, face: 5, ownFaces, seated: false });
      expect(out.total).toBe("10 dice on the table.");
      expect(out.hold).toBeNull();
    }
    const { PickerHelp } = (await import("@/components/PickerHelp")) as any;
    const html = renderToStaticMarkup(
      <PickerHelp playerCount={2} quantity={3} face={5} ownFaces={null} seated={false} />,
    );
    expect(html).not.toContain("You hold");
    expect(html).not.toContain("Unlock to see");
  });
});

// ---- E6-R4 ---------------------------------------------------------------------------------------------------
describe("E6-R4: rules card", () => {
  it("E6-R4: at most four lines", async () => {
    const { RULES_SHORT } = (await import("@/lib/rules")) as any;
    expect(Array.isArray(RULES_SHORT)).toBe(true);
    expect(RULES_SHORT.length).toBeGreaterThan(0);
    expect(RULES_SHORT.length).toBeLessThanOrEqual(4);
    // The four ideas, in order: bid on all dice; raise or call LIAR!; LIAR! reveals every die; the count decides.
    const [bid, raise, reveal, count] = RULES_SHORT as string[];
    expect(bid).toMatch(/all .*dice/i);
    expect(raise).toMatch(/raise/i);
    expect(raise).toContain("LIAR!");
    expect(reveal).toContain("LIAR!");
    expect(reveal).toMatch(/every die/i);
    expect(count).toMatch(/count/i);
    expect(count).toMatch(/lose/i);

    const { RulesCard } = (await import("@/components/RulesCard")) as any;
    const html = renderToStaticMarkup(<RulesCard defaultOpen />);
    expect(html.match(/<li[\s>]/g) ?? []).toHaveLength(RULES_SHORT.length);
  });

  it("E6-R4: same source as how-to-play", async () => {
    const { RULES_SHORT } = (await import("@/lib/rules")) as any;
    const { RulesCard } = (await import("@/components/RulesCard")) as any;
    const { HowToPlayCards } = (await import("@/components/HowToPlayCards")) as any;
    const card = renderToStaticMarkup(<RulesCard defaultOpen />);
    const page = renderToStaticMarkup(<HowToPlayCards />);
    const escape = (s: string) => renderToStaticMarkup(<>{s}</>);
    for (const line of RULES_SHORT as string[]) {
      expect(card).toContain(escape(line));
      expect(page).toContain(escape(line));
    }
  });

  it("E6-R4: collapsible", async () => {
    const { RulesCard } = (await import("@/components/RulesCard")) as any;
    const open = renderToStaticMarkup(<RulesCard defaultOpen />);
    const closed = renderToStaticMarkup(<RulesCard defaultOpen={false} />);
    expect(open).toMatch(/<details[^>]*\sopen(=""|\s|>)/);
    expect(open).toMatch(/<summary[^>]*>[^<]*How this works/);
    expect(closed).toMatch(/<details/);
    expect(closed).not.toMatch(/<details[^>]*\sopen(=""|\s|>)/);
  });
});

// ---- E6-R5 ---------------------------------------------------------------------------------------------------
describe("E6-R5: practice round", () => {
  afterEach(() => vi.restoreAllMocks());

  const PLAYER = [5, 5, 2, 3, 1];
  const COMPUTER = [5, 1, 1, 1, 1];
  const fixedDeal = () => ({ player: [...PLAYER], computer: [...COMPUTER] });

  it("E6-R5: deal gives two hands of five dice 1..6", async () => {
    const { dealPractice } = (await import("@/lib/practice")) as any;
    const spy = vi.spyOn(globalThis.crypto, "getRandomValues");
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const { player, computer } = dealPractice();
      expect(player).toHaveLength(5);
      expect(computer).toHaveLength(5);
      for (const d of [...player, ...computer]) {
        expect(Number.isInteger(d)).toBe(true);
        expect(d).toBeGreaterThanOrEqual(1);
        expect(d).toBeLessThanOrEqual(6);
        seen.add(d);
      }
    }
    expect(spy).toHaveBeenCalled();
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("E6-R5: same bid rule as the game", async () => {
    const { startPractice, playerBid } = (await import("@/lib/practice")) as any;
    const fresh = startPractice({ deal: fixedDeal, first: "you" });
    for (let q = 0; q <= 11; q++) {
      for (let f = 0; f <= 7; f++) {
        const expected = checkBid({ playerCount: 2, prevQuantity: 0, prevFace: 0 }, q, f);
        const out = playerBid(fresh, q, f);
        if (expected === "ok") expect(out.ok).toBe(true);
        else expect(out).toEqual({ ok: false, error: expected });
      }
    }
    // After a 3 × four from the computer, the same raises are legal and illegal as in the contract.
    const { computerTurn } = (await import("@/lib/practice")) as any;
    const afterComputer = computerTurn(startPractice({ deal: fixedDeal, first: "computer" }), () => ({
      kind: "bid",
      quantity: 3,
      face: 4,
    }));
    for (const [q, f] of [
      [3, 4],
      [3, 3],
      [2, 6],
      [3, 5],
      [4, 1],
      [11, 1],
    ] as const) {
      const expected = checkBid({ playerCount: 2, prevQuantity: 3, prevFace: 4 }, q, f);
      const out = playerBid(afterComputer, q, f);
      expect(out.ok ? "ok" : out.error).toBe(expected);
    }
  });

  it("E6-R5: computer sees only its own dice", async () => {
    const { computerMove } = (await import("@/lib/computerPlayer")) as any;
    expect(computerMove.length).toBe(1);

    const { startPractice, playerBid, computerTurn } = (await import("@/lib/practice")) as any;
    const player = [1, 1, 1, 1, 1];
    const computer = [6, 6, 6, 6, 6];
    const calls: any[] = [];
    const decide = (input: any) => {
      calls.push(input);
      return computerMove(input);
    };
    // Computer opens, the player raises, the computer answers.
    let state = computerTurn(startPractice({ deal: () => ({ player, computer }), first: "computer" }), decide);
    const raise = playerBid(state, state.bids.at(-1).quantity + 1, 1);
    expect(raise.ok).toBe(true);
    state = computerTurn(raise.state, decide);

    expect(calls.length).toBe(2);
    for (const input of calls) {
      expect(Object.keys(input).sort()).toEqual(["bid", "ownDice", "playerCount"]);
      expect(input.ownDice).toEqual(computer);
      expect(input.ownDice).not.toBe(player);
      expect(input.playerCount).toBe(2);
    }
  });

  it("E6-R5: computer calls LIAR on an impossible bid", async () => {
    const { computerMove } = (await import("@/lib/computerPlayer")) as any;
    // Holds no six; only 5 unknown dice: 6 × six is impossible.
    expect(computerMove({ ownDice: [1, 2, 3, 4, 1], bid: { quantity: 6, face: 6 }, playerCount: 2 })).toEqual({
      kind: "liar",
    });
    // No legal raise left (10 × six with 2 players): LIAR! is the only move.
    expect(computerMove({ ownDice: [6, 6, 6, 6, 6], bid: { quantity: 10, face: 6 }, playerCount: 2 })).toEqual({
      kind: "liar",
    });
    // Control: a likely bid is raised, with a legal bid (not always LIAR!).
    const move = computerMove({ ownDice: [6, 6, 1, 2, 3], bid: { quantity: 2, face: 6 }, playerCount: 2 });
    expect(move).toEqual({ kind: "bid", quantity: 3, face: 6 });
    // Opening: always a legal bid.
    const open = computerMove({ ownDice: [2, 2, 4, 4, 1], bid: null, playerCount: 2 });
    expect(open.kind).toBe("bid");
    expect(checkBid({ playerCount: 2, prevQuantity: 0, prevFace: 0 }, open.quantity, open.face)).toBe("ok");
  });

  it("E6-R5: round ends with reveal and verdict", async () => {
    const { startPractice, playerBid, playerLiar, computerTurn } = (await import("@/lib/practice")) as any;
    const { computerMove } = (await import("@/lib/computerPlayer")) as any;
    const { verdict } = (await import("@/lib/reveal")) as any;

    // The player bids 4 × five; the computer holds one five, so 4 is unlikely and it calls LIAR!.
    const bid = playerBid(startPractice({ deal: fixedDeal, first: "you" }), 4, 5);
    expect(bid.ok).toBe(true);
    const done = computerTurn(bid.state, computerMove);
    expect(done.phase).toBe("revealed");
    expect(done.player).toEqual(PLAYER);
    expect(done.computer).toEqual(COMPUTER);
    expect(done.verdict).toEqual(verdict([...PLAYER, ...COMPUTER], 4, 5));
    expect(done.verdict.sentence).toBe(
      "Bid: at least 4 × five. The table had 3 fives. The bid was FALSE: the bidder loses.",
    );
    expect(done.loser).toBe("you");

    // The other way: the computer opens, the player calls LIAR!.
    const opened = computerTurn(startPractice({ deal: fixedDeal, first: "computer" }), () => ({
      kind: "bid",
      quantity: 2,
      face: 5,
    }));
    const called = playerLiar(opened);
    expect(called.ok).toBe(true);
    expect(called.state.phase).toBe("revealed");
    expect(called.state.verdict.sentence).toBe(
      "Bid: at least 2 × five. The table had 3 fives. The bid was TRUE: the caller loses.",
    );
    expect(called.state.loser).toBe("you");

    // LIAR! with no bid yet is refused.
    expect(playerLiar(startPractice({ deal: fixedDeal, first: "you" })).ok).toBe(false);
  });

  it("E6-R5: no network during practice", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("network used during practice");
    });
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const { startPractice, playerBid, computerTurn } = (await import("@/lib/practice")) as any;
      const { computerMove } = (await import("@/lib/computerPlayer")) as any;
      const bid = playerBid(startPractice({ first: "you" }), 1, 6);
      computerTurn(bid.state, computerMove);

      // The page shows the practice round with its label, and rendering it touches no network.
      const { default: HowToPlayPage } = (await import("@/app/how-to-play/page")) as any;
      const html = renderToStaticMarkup(<HowToPlayPage />);
      expect(html).toContain("Practice round");
      expect(html).toContain("Practice: nothing goes on chain and these dice are not encrypted.");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }

    // Static: the practice code imports no wallet, chain, relayer or FHE code and never touches storage.
    for (const rel of ["../lib/practice.ts", "../lib/computerPlayer.ts", "../components/PracticeRound.tsx"]) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
      expect(src, rel).not.toMatch(
        /from\s+["'](wagmi|viem|@zama-fhe\/[^"']*|@tanstack\/[^"']*|@\/chain\/[^"']*|@\/fhe\/[^"']*)["']/,
      );
      expect(src, rel).not.toMatch(/\b(fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/);
      expect(src, rel).not.toMatch(/\b(localStorage|sessionStorage|indexedDB)\b/);
    }
  });
});
