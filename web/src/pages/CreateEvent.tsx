/**
 * Create event — full validation before anything goes near the chain, then
 * one explicit wallet approval that creates the event and escrows the bond.
 */
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { SUPPORTED_ASSETS } from "../lib/stellar/config";
import { POLICY } from "../lib/data";
import { useTx } from "../lib/tx";
import { useWallet } from "../wallet/WalletContext";
import { actionCreateEvent } from "../lib/actions";
import { formatAmount, localInputToUnix, nowLocalInput } from "../lib/format";
import { ConnectPanel } from "../components/ConnectPanel";
import { Button, Field, Panel } from "../components/ui";

function parseAmountToStroops(input: string, decimals: number): bigint {
  const trimmed = input.trim();
  if (!trimmed) return 0n;
  try {
    const [whole, frac = ""] = trimmed.split(".");
    const fracPadded = (frac + "0".repeat(decimals)).slice(0, decimals);
    const s = `${whole || "0"}${fracPadded}`;
    return BigInt(s || "0");
  } catch {
    return 0n;
  }
}

export function CreateEvent() {
  const wallet = useWallet();
  const tx = useTx();
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [location, setLocation] = useState("");
  const [onlineDetails, setOnlineDetails] = useState("");
  const [assetId, setAssetId] = useState<"XLM" | "USDC">("XLM");
  const [deposit, setDeposit] = useState("1");
  const [bond, setBond] = useState("1");
  const [capacity, setCapacity] = useState("20");
  const [eventTime, setEventTime] = useState(nowLocalInput(120));
  const [cutoffMinsBefore, setCutoffMinsBefore] = useState("60");
  const [durationMins, setDurationMins] = useState("180");
  const [checkinBeforeMins, setCheckinBeforeMins] = useState("30");
  const [policy, setPolicy] = useState<number>(POLICY.ATTENDEES);
  const [beneficiary, setBeneficiary] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<number | null>(null);

  const asset = SUPPORTED_ASSETS.find((a) => a.id === assetId) ?? SUPPORTED_ASSETS[0];

  const depositStroops = parseAmountToStroops(deposit, 7); // decimals read at submit time below
  const bondStroops = parseAmountToStroops(bond, 7);

  const times = useMemo(() => {
    const start = localInputToUnix(eventTime);
    const offset = (mins: string, fallback: number) => {
      const n = Number(mins);
      return Number.isFinite(n) && n > 0 ? n : fallback;
    };
    const cutoff = start - offset(cutoffMinsBefore, 60) * 60;
    const checkinOpen = start - offset(checkinBeforeMins, 30) * 60;
    const endTime = start + offset(durationMins, 180) * 60;
    return { start, cutoff, checkinOpen, endTime };
  }, [eventTime, cutoffMinsBefore, checkinBeforeMins, durationMins]);

  const validate = (): string | null => {
    if (!name.trim()) return "Give your event a name.";
    if (!location.trim() && !onlineDetails.trim())
      return "A physical location or online meeting details are required.";
    if (depositStroops <= 0n) return "The deposit must be a positive amount.";
    if (bondStroops < 0n) return "The bond cannot be negative.";
    const cap = Number(capacity);
    if (!Number.isInteger(cap) || cap < 1 || cap > 500)
      return "Capacity must be an integer between 1 and 500.";
    if (times.start <= 0) return "Pick a start time.";
    if (times.cutoff <= Math.floor(Date.now() / 1000))
      return "The reservation cutoff must be in the future.";
    if (times.cutoff > times.checkinOpen)
      return "The reservation cutoff must be before the check-in opening time.";
    if (times.endTime <= times.start) return "The event must last at least a minute.";
    if (policy === POLICY.BENEFICIARY && beneficiary.trim().length < 10)
      return "The beneficiary policy needs a valid Stellar address.";
    return null;
  };

  const submit = async () => {
    setError(null);
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    if (!wallet.address) return;
    // Read the real decimals from the SAC before encoding amounts.
    const { readForeignContract } = await import("../lib/stellar/read");
    const decimals = Number(
      await readForeignContract<unknown>(asset.sac, "decimals", []).catch(() => 7),
    );
    const depositAmount = parseAmountToStroops(deposit, decimals);
    const bondAmount = parseAmountToStroops(bond, decimals);

    const result = await tx.run({
      title: `Create "${name.trim()}"`,
      request: await actionCreateEvent(wallet.address, {
        name: name.trim(),
        description: description.trim(),
        eventTime: times.start,
        location: location.trim(),
        onlineDetails: onlineDetails.trim(),
        sac: asset.sac,
        depositAmount,
        capacity: Number(capacity),
        reservationCutoff: times.cutoff,
        checkinOpen: times.checkinOpen,
        endTime: times.endTime,
        policy,
        beneficiary: policy === POLICY.BENEFICIARY ? beneficiary.trim() : null,
        bondAmount,
      }),
      successMessage: `Event created. Bond of ${bond || "0"} ${asset.code} is escrowed.`,
    });
    if (result) {
      // The event id is the next id; refresh queries will confirm it.
      setCreatedId(null);
      navigate("/app/organizer");
    }
  };

  return (
    <div style={{ maxWidth: "44rem" }}>
      <h2 style={{ marginBottom: "0.2rem" }}>Create an event</h2>
      <p className="muted fine" style={{ marginBottom: "1rem" }}>
        One wallet approval creates the event and locks your organizer bond.
        Guests' deposits are held by the same contract until check-in.
      </p>

      {wallet.status !== "connected" ? <ConnectPanel /> : null}

      <Panel>
        <Field label="Event name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Kano Dev Meetup — Building on Stellar" />
        </Field>
        <Field label="Description" hint="What should guests expect?">
          <textarea className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="form-row">
          <Field label="Location" hint="Physical venue, city…">
            <input className="input" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Ado Bayero Mall, Kano" />
          </Field>
          <Field label="Online details" hint="Meeting link — optional if a venue is given">
            <input className="input" value={onlineDetails} onChange={(e) => setOnlineDetails(e.target.value)} placeholder="meet link / room id" />
          </Field>
        </div>

        <div className="form-row">
          <Field label="Deposit asset">
            <select className="select" value={assetId} onChange={(e) => setAssetId(e.target.value as "XLM" | "USDC")}>
              {SUPPORTED_ASSETS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.code})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Deposit per guest" hint={`Refunded at check-in; forfeited by no-shows.`}>
            <input className="input" value={deposit} onChange={(e) => setDeposit(e.target.value)} inputMode="decimal" placeholder="1" />
          </Field>
        </div>
        <div className="form-row">
          <Field label="Capacity" hint="1–500 spots (on-chain enforced).">
            <input className="input" value={capacity} onChange={(e) => setCapacity(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label="Your organizer bond" hint="Split among guests if you cancel or never activate check-in.">
            <input className="input" value={bond} onChange={(e) => setBond(e.target.value)} inputMode="decimal" placeholder="1" />
          </Field>
        </div>

        <Field label="Start time">
          <input
            className="input"
            type="datetime-local"
            value={eventTime}
            onChange={(e) => setEventTime(e.target.value)}
          />
        </Field>
        <div className="form-row">
          <Field label="Reservations close (minutes before start)">
            <input className="input" value={cutoffMinsBefore} onChange={(e) => setCutoffMinsBefore(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label="Check-in opens (minutes before start)">
            <input className="input" value={checkinBeforeMins} onChange={(e) => setCheckinBeforeMins(e.target.value)} inputMode="numeric" />
          </Field>
        </div>
        <div className="form-row">
          <Field label="Event duration (minutes)">
            <input className="input" value={durationMins} onChange={(e) => setDurationMins(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label="No-show policy">
            <select className="select" value={policy} onChange={(e) => setPolicy(Number(e.target.value))}>
              <option value={POLICY.ATTENDEES}>Split among attendees</option>
              <option value={POLICY.ORGANIZER}>To me (the organizer)</option>
              <option value={POLICY.BENEFICIARY}>To a beneficiary</option>
            </select>
          </Field>
        </div>
        {policy === POLICY.BENEFICIARY ? (
          <Field label="Beneficiary address" hint="Receives the forfeited no-show deposits.">
            <input className="input" value={beneficiary} onChange={(e) => setBeneficiary(e.target.value)} placeholder="G…" />
          </Field>
        ) : null}

        {error ? (
          <div className="fine" style={{ color: "var(--danger)", marginBottom: "0.7rem" }}>
            {error}
          </div>
        ) : null}

        <Button block disabled={tx.busy || wallet.status !== "connected"} onClick={() => void submit()}>
          {tx.busy ? "Working…" : `Create event${bondStroops > 0n ? ` + lock ${bond} ${asset.code} bond` : ""}`}
        </Button>
        <div className="fine" style={{ marginTop: "0.6rem" }}>
          After creation, your event goes live immediately and appears in Explore.
          You can activate check-in, scan tickets and settle from the{" "}
          <Link to="/app/organizer">organizer dashboard</Link>.
        </div>
      </Panel>

      {createdId !== null ? (
        <div className="fine" style={{ marginTop: "0.6rem" }}>
          Created event #{createdId}.
        </div>
      ) : null}
    </div>
  );
}
