import { useState } from "react";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { Select } from "@/components/ui/Select";
import { Label } from "@/components/ui/Label";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import { DisciplineBall } from "@/components/ui/DisciplineBall";
import { groupCount, minimumEntrants } from "@/libs/algorithms/bracket";
import { pairRules } from "@/libs/algorithms/pairs";
import {
  CATEGORIES,
  DISCIPLINES,
  type Category,
  type Discipline,
  type GameMode,
  type TournamentFormat,
  type TournamentValues,
} from "@/types";
import { useT } from "@/i18n";

export type { TournamentValues };

/** A new tournament's settings, and what a setting its format has no use for
 *  is stored as. Matches the columns' defaults in sql/schema.sql (advance has
 *  none: it is null unless the format has groups). */
const DEFAULTS = {
  advance: 4,
  single_from: 2,
  race_to: 5,
  points_win: 3,
  points_play: 1,
  winners: 3,
} as const;

const ADVANCE = [2, 4, 8, 16];

/** How far the double elimination runs, in players left when the two brackets
 *  merge. 2 is the grand final — the whole draw played double elimination. */
const SINGLE_FROM = [2, 16, 8, 4];

/**
 * Four fields, so it lives in the club page's sheet rather than a route of its
 * own. `legs` and `advance` only appear where they mean something — a knockout
 * has no second leg, and only a group tournament has a cut.
 *
 * `locked` is the same form once the draw is cut: what a tournament says can
 * still be corrected mid-run — its name, its dates, what it costs, the notes
 * an organiser keeps prizes in — but what it *is* cannot, because the fixtures
 * on the table were generated from it. The hidden fields keep their stored
 * values and are submitted unchanged.
 */
export default function TournamentForm({
  initialValues,
  onSubmit,
  onCancel,
  isSubmitting = false,
  locked = false,
}: {
  initialValues?: TournamentValues;
  onSubmit: (values: TournamentValues) => void;
  onCancel: () => void;
  isSubmitting?: boolean;
  /** The draw already exists: hide everything it was generated from. */
  locked?: boolean;
}) {
  const { t, locale } = useT();
  const [name, setName] = useState(initialValues?.name ?? "");
  const [startsOn, setStartsOn] = useState(initialValues?.starts_on ?? "");
  const [endsOn, setEndsOn] = useState(initialValues?.ends_on ?? "");
  const [entryFee, setEntryFee] = useState(initialValues?.entry_fee ?? "");
  const [notes, setNotes] = useState(initialValues?.notes ?? "");
  const [requiresPayment, setRequiresPayment] = useState(
    initialValues?.requires_payment ?? false,
  );
  const [format, setFormat] = useState<TournamentFormat>(
    initialValues?.format ?? "double_elim",
  );
  /** Empty = every division, the same as ticking all three. */
  const [categories, setCategories] = useState<Category[]>(
    initialValues?.categories ?? [],
  );
  const toggleCategory = (c: Category) =>
    setCategories((cs) =>
      cs.includes(c) ? cs.filter((x) => x !== c) : [...cs, c].sort(),
    );
  const [mode, setMode] = useState<GameMode>(initialValues?.mode ?? "single");
  const [winners, setWinners] = useState(
    initialValues?.winners ?? DEFAULTS.winners,
  );
  const [winnersByCategory, setWinnersByCategory] = useState(
    initialValues?.winners_by_category ?? false,
  );
  const [pairMinSum, setPairMinSum] = useState<number | null>(
    initialValues?.pair_min_sum ?? null,
  );
  // Only the rules these divisions can actually use — see pairRules. A rule
  // picked for another set of divisions drops back to "anyone".
  const rules = pairRules(categories.length ? categories : null);
  const pairRule = rules.some((r) => r.minSum === pairMinSum)
    ? pairMinSum
    : null;
  const pairList = new Intl.ListFormat(locale, { type: "disjunction" });
  const [legs, setLegs] = useState<1 | 2>(initialValues?.legs ?? 1);
  const [advance, setAdvance] = useState(
    initialValues?.advance ?? DEFAULTS.advance,
  );
  const [singleFrom, setSingleFrom] = useState(
    initialValues?.single_from ?? DEFAULTS.single_from,
  );
  const [discipline, setDiscipline] = useState<Discipline>(
    initialValues?.discipline ?? "9ball",
  );
  const [raceTo, setRaceTo] = useState(
    String(initialValues?.race_to ?? DEFAULTS.race_to),
  );
  const [raceSemi, setRaceSemi] = useState(
    initialValues?.race_semi ? String(initialValues.race_semi) : "",
  );
  const [raceFinal, setRaceFinal] = useState(
    initialValues?.race_final ? String(initialValues.race_final) : "",
  );
  const [pointsWin, setPointsWin] = useState(
    String(initialValues?.points_win ?? DEFAULTS.points_win),
  );
  const [pointsPlay, setPointsPlay] = useState(
    String(initialValues?.points_play ?? DEFAULTS.points_play),
  );

  const roundRobin = format === "league" || format === "group_knockout";
  // A round robin has no closing stage, so a longer final would have nothing
  // to attach to.
  const hasFinal = format !== "league";
  const race = Number(raceTo);
  const raceValid = Number.isInteger(race) && race >= 1 && race <= 50;
  const optional = (value: string) => (value === "" ? null : Number(value));
  const pointsValid = (value: string) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 && n <= 20;
  };
  const pointsInvalid =
    format === "league" &&
    (!pointsValid(pointsWin) || !pointsValid(pointsPlay));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (!raceValid) return;
    if (pointsInvalid) return;
    onSubmit({
      name: name.trim(),
      starts_on: startsOn || null,
      // An end with no start is half a range, and the CHECK on the table
      // refuses it — see sql/schema.sql.
      ends_on: startsOn && endsOn ? endsOn : null,
      entry_fee: entryFee.trim() || null,
      notes: notes.trim() || null,
      requires_payment: requiresPayment,
      format,
      categories:
        categories.length === 0 || categories.length === CATEGORIES.length
          ? null
          : categories,
      mode,
      pair_min_sum: mode === "doubles" ? pairRule : null,
      legs,
      advance: format === "group_knockout" ? advance : null,
      single_from: format === "double_elim" ? singleFrom : DEFAULTS.single_from,
      discipline,
      race_to: race,
      race_semi: hasFinal ? optional(raceSemi) : null,
      race_final: hasFinal ? optional(raceFinal) : null,
      points_win: format === "league" ? Number(pointsWin) : DEFAULTS.points_win,
      points_play:
        format === "league" ? Number(pointsPlay) : DEFAULTS.points_play,
      winners,
      // Only a singles league has a table to split by division.
      winners_by_category:
        format === "league" && mode !== "doubles" && winnersByCategory,
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="grid content-start gap-4 sm:grid-cols-2"
    >
      <div className="space-y-1.5">
        <Label htmlFor="tournament-name">{t("tournaments.name")}</Label>
        <Input
          id="tournament-name"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          required
          disabled={isSubmitting}
        />
      </div>

      {/* Native date inputs: the browser already owns the calendar, the
          locale, the keyboard on a phone and the min/max clamp. A picker
          component would be a dependency for a field an organiser fills in
          once. */}
      <fieldset className="space-y-1.5">
        <Label htmlFor="tournament-starts">{t("tournaments.dates")}</Label>
        <div className="grid grid-cols-2 gap-3">
          <Input
            id="tournament-starts"
            type="date"
            value={startsOn}
            aria-label={t("tournaments.startsOn")}
            onChange={(e) => setStartsOn(e.target.value)}
            disabled={isSubmitting}
          />
          <Input
            type="date"
            value={endsOn}
            // A day at a time: a range cannot end before it starts, and
            // nothing to end until there is a start.
            min={startsOn || undefined}
            disabled={isSubmitting || !startsOn}
            aria-label={t("tournaments.endsOn")}
            onChange={(e) => setEndsOn(e.target.value)}
          />
        </div>
        <p className="text-caption text-ink-faint">
          {t("tournaments.datesHint")}
        </p>
      </fieldset>

      <div className="space-y-1.5">
        <Label htmlFor="tournament-fee">{t("tournaments.entryFee")}</Label>
        {/* Text, not a number: "15 €", "20 € / 10 € socios" and "free for
            members" are all real answers and none of them is an amount. */}
        <Input
          id="tournament-fee"
          value={entryFee}
          maxLength={80}
          placeholder={t("tournaments.entryFeePlaceholder")}
          onChange={(e) => setEntryFee(e.target.value)}
          disabled={isSubmitting}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="tournament-requires-payment">
          {t("tournaments.requiresPayment")}
        </Label>
        <input
          id="tournament-requires-payment"
          type="checkbox"
          checked={requiresPayment}
          onChange={(e) => setRequiresPayment(e.target.checked)}
          disabled={isSubmitting}
          className="h-4 w-4 cursor-pointer rounded-[4px] accent-[var(--color-strike)] disabled:cursor-not-allowed"
        />
        <span className="text-caption text-ink-faint ml-2">
          {t("tournaments.requiresPaymentHint")}
        </span>
      </div>

      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor="tournament-notes">{t("tournaments.notes")}</Label>
        <Textarea
          id="tournament-notes"
          value={notes}
          maxLength={2000}
          rows={3}
          placeholder={t("tournaments.notesPlaceholder")}
          onChange={(e) => setNotes(e.target.value)}
          disabled={isSubmitting}
        />
      </div>

      {locked && (
        <p className="text-caption text-ink-faint sm:col-span-2">
          {t("tournaments.lockedHint")}
        </p>
      )}

      {!locked && (
        <div className="space-y-1.5">
          <Label htmlFor="tournament-format">{t("tournaments.format")}</Label>
          <Segmented<TournamentFormat>
            value={format}
            onChange={setFormat}
            label={t("tournaments.format")}
            options={[
              { value: "double_elim", label: t("tournaments.doubleElim") },
              { value: "league", label: t("tournaments.league") },
              {
                value: "group_knockout",
                label: t("tournaments.groupKnockout"),
              },
            ]}
          />
          <p className="text-caption text-ink-faint">
            {t(`tournaments.hint.${format}`)}
          </p>
        </div>
      )}

      {!locked && (
        <fieldset className="space-y-1.5">
          <legend className="mb-1.5">
            <Label>{t("tournaments.category")}</Label>
          </legend>
          {/* Checkboxes, not a select: a tournament can take one division or
              two together (1st and 2nd, say). */}
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {CATEGORIES.map((c) => (
              <label
                key={c}
                className="flex cursor-pointer items-center gap-2 text-body text-ink"
              >
                <input
                  type="checkbox"
                  checked={categories.includes(c)}
                  onChange={() => toggleCategory(c)}
                  disabled={isSubmitting}
                  className="h-4 w-4 cursor-pointer rounded-[4px] accent-[var(--color-strike)] disabled:cursor-not-allowed"
                />
                {t(`category.${c}`)}
              </label>
            ))}
          </div>
          <p className="text-caption text-ink-faint">
            {t("tournaments.categoriesHint")}
          </p>
        </fieldset>
      )}

      {/* Only when creating: the entrants of a singles tournament are not
          pairs, and turning it into one would leave every entry half-made. */}
      {!initialValues && (
        <div className="space-y-1.5">
          <Label htmlFor="tournament-mode">{t("tournaments.mode")}</Label>
          <Segmented<GameMode>
            value={mode}
            onChange={setMode}
            label={t("tournaments.mode")}
            options={[
              { value: "single", label: t("games.single") },
              { value: "doubles", label: t("tournaments.couples") },
            ]}
          />
        </div>
      )}

      {!locked && mode === "doubles" && rules.length > 0 && (
        <div className="space-y-1.5">
          <Label htmlFor="tournament-pair-sum">
            {t("tournaments.pairMinSum")}
          </Label>
          <Select
            id="tournament-pair-sum"
            value={pairRule ?? ""}
            onChange={(e) =>
              setPairMinSum(e.target.value ? Number(e.target.value) : null)
            }
            disabled={isSubmitting}
          >
            <option value="">{t("tournaments.pairAny")}</option>
            {/* Named by the pairs they rule out, not by the sum they
                stand for. */}
            {rules.map((r) => (
              <option key={r.minSum} value={r.minSum}>
                {t("tournaments.pairForbid", {
                  pairs: pairList.format(
                    r.forbidden.map((pair) =>
                      pair.map((n) => t("category.short", { n })).join("+"),
                    ),
                  ),
                })}
              </option>
            ))}
          </Select>
          <p className="text-caption text-ink-faint">
            {t("tournaments.pairMinSumHint")}
          </p>
        </div>
      )}

      {!locked && roundRobin && (
        <div className="space-y-1.5">
          <Label htmlFor="tournament-legs">{t("tournaments.legs")}</Label>
          <Select
            id="tournament-legs"
            value={legs}
            onChange={(e) => setLegs(Number(e.target.value) as 1 | 2)}
            disabled={isSubmitting}
          >
            <option value={1}>{t("tournaments.legs1")}</option>
            <option value={2}>{t("tournaments.legs2")}</option>
          </Select>
        </div>
      )}

      {!locked && format === "group_knockout" && (
        <div className="space-y-1.5">
          <Label htmlFor="tournament-advance">{t("tournaments.advance")}</Label>
          <Select
            id="tournament-advance"
            value={advance}
            onChange={(e) => setAdvance(Number(e.target.value))}
            disabled={isSubmitting}
          >
            {ADVANCE.map((n) => (
              <option key={n} value={n}>
                {t("tournaments.advanceN", { n })}
              </option>
            ))}
          </Select>
          {/* The number of groups follows from the cut: top two from each. */}
          <p className="text-caption text-ink-faint">
            {t("tournaments.advanceHint", {
              groups: groupCount(advance),
              min: minimumEntrants("group_knockout", advance),
            })}
          </p>
        </div>
      )}

      {!locked && format === "league" && (
        <fieldset className="space-y-1.5">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="tournament-points-win">
                {t("tournaments.pointsWin")}
              </Label>
              <Input
                id="tournament-points-win"
                type="number"
                inputMode="numeric"
                min={0}
                max={20}
                value={pointsWin}
                onChange={(e) => setPointsWin(e.target.value)}
                className="font-mono"
                disabled={isSubmitting}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tournament-points-play">
                {t("tournaments.pointsPlay")}
              </Label>
              <Input
                id="tournament-points-play"
                type="number"
                inputMode="numeric"
                min={0}
                max={20}
                value={pointsPlay}
                onChange={(e) => setPointsPlay(e.target.value)}
                className="font-mono"
                disabled={isSubmitting}
              />
            </div>
          </div>
          <p className="text-caption text-ink-faint">
            {t("tournaments.pointsHint")}
          </p>
        </fieldset>
      )}

      {/* Not behind `locked`: who gets crowned is read off the results, not
          generated into the draw, so it can still change once it is done. */}
      <div className="space-y-1.5">
        <Label htmlFor="tournament-winners">{t("tournaments.winners")}</Label>
        <Select
          id="tournament-winners"
          value={winners}
          onChange={(e) => setWinners(Number(e.target.value))}
          disabled={isSubmitting}
        >
          {[1, 2, 3].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
        {format === "league" && mode !== "doubles" && (
          <div className="pt-1">
            <input
              id="tournament-winners-by-category"
              type="checkbox"
              checked={winnersByCategory}
              onChange={(e) => setWinnersByCategory(e.target.checked)}
              disabled={isSubmitting}
              className="h-4 w-4 cursor-pointer rounded-[4px] accent-[var(--color-strike)] disabled:cursor-not-allowed"
            />
            <label
              htmlFor="tournament-winners-by-category"
              className="ml-2 text-caption text-ink"
            >
              {t("tournaments.winnersByCategory")}
            </label>
          </div>
        )}
      </div>

      {!locked && format === "double_elim" && (
        <div className="space-y-1.5">
          <Label htmlFor="tournament-single-from">
            {t("tournaments.singleFrom")}
          </Label>
          <Select
            id="tournament-single-from"
            value={singleFrom}
            onChange={(e) => setSingleFrom(Number(e.target.value))}
            disabled={isSubmitting}
          >
            {SINGLE_FROM.map((n) => (
              <option key={n} value={n}>
                {n === 2
                  ? t("tournaments.singleFromNever")
                  : t("tournaments.singleFromN", { n })}
              </option>
            ))}
          </Select>
          {/* A cutoff wider than the field is not an error: the draw is then
              single elimination throughout. */}
          <p className="text-caption text-ink-faint">
            {t(
              singleFrom === 2
                ? "tournaments.singleFromHintNever"
                : "tournaments.singleFromHint",
              { n: singleFrom },
            )}
          </p>
        </div>
      )}

      {!locked && (
        <div className="space-y-1.5">
          <Label htmlFor="tournament-discipline">
            {t("tournaments.discipline")}
          </Label>
          <Segmented<Discipline>
            value={discipline}
            onChange={setDiscipline}
            label={t("tournaments.discipline")}
            options={DISCIPLINES.map((d) => ({
              value: d,
              label: t(`discipline.${d}`),
              icon: <DisciplineBall discipline={d} />,
            }))}
          />
        </div>
      )}

      {/* Not behind `locked`: a race length is what a score is checked against,
          not something the fixtures were generated from — and a final is
          often lengthened once the groups are over. */}
      <fieldset className="space-y-1.5">
        <Label htmlFor="tournament-race">{t("tournaments.raceTo")}</Label>
        <div className={hasFinal ? "grid grid-cols-3 gap-3" : ""}>
          <Input
            id="tournament-race"
            type="number"
            inputMode="numeric"
            min={1}
            max={50}
            value={raceTo}
            onChange={(e) => setRaceTo(e.target.value)}
            className="font-mono"
            required
            disabled={isSubmitting}
          />
          {/* Blank means "same as the base race" — an organiser who wants one
              length throughout should not have to type it three times. */}
          {hasFinal && (
            <>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={50}
                value={raceSemi}
                placeholder={raceTo}
                aria-label={t("tournaments.raceSemi")}
                onChange={(e) => setRaceSemi(e.target.value)}
                className="font-mono"
                disabled={isSubmitting}
              />
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={50}
                value={raceFinal}
                placeholder={raceTo}
                aria-label={t("tournaments.raceFinal")}
                onChange={(e) => setRaceFinal(e.target.value)}
                className="font-mono"
                disabled={isSubmitting}
              />
            </>
          )}
        </div>
        <p className="text-caption text-ink-faint">
          {hasFinal ? t("tournaments.raceHint") : t("tournaments.raceHintFlat")}
        </p>
      </fieldset>

      <div className="flex justify-end gap-3 pt-2 sm:col-span-2">
        <Button
          type="button"
          variant="secondary"
          onClick={onCancel}
          disabled={isSubmitting}
        >
          {t("common.cancel")}
        </Button>
        <Button
          type="submit"
          disabled={isSubmitting || !name.trim() || !raceValid || pointsInvalid}
        >
          {isSubmitting ? t("common.saving") : t("common.save")}
        </Button>
      </div>
    </form>
  );
}
