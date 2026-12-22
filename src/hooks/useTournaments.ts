import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/libs/supabase/browser";
import { useAuth } from "@/hooks/useAuth";
import { refreshResults, refreshTournaments } from "@/libs/browser/refresh";
import {
  gameTournamentsQuery,
  leagueFixturesQuery,
  myPendingMatchesQuery,
  myTournamentIdsQuery,
  tournamentQuery,
  tournamentsQuery,
  type TournamentDetail,
  type TournamentListItem,
} from "@/queries/tournaments";
import {
  buildLateEntry,
  planKnockout,
  drawFeeders,
  drawKnockout as drawLinks,
  resolveBracket,
  planStart,
  type FixturePlan,
  type PlannedMatch,
} from "@/libs/algorithms/bracket";
import { sendPush } from "@/libs/server/push.functions";
import type {
  Discipline,
  Player,
  Tournament,
  TournamentMatch,
  TournamentValues,
} from "@/types";

export type { TournamentDetail, TournamentListItem };

/** PostgREST returns the aggregate as a one-row array, or none at all. */
export const entrantCount = (t: TournamentListItem) =>
  t.tournament_players[0]?.count ?? 0;

export const useTournaments = () => {
  const { activeClubId } = useAuth();
  return useQuery(tournamentsQuery(activeClubId));
};

export const useTournament = (id?: number) =>
  useQuery({ ...tournamentQuery(id ?? 0), enabled: !!id });

export const useGameTournaments = (gameIds: string[]) =>
  useQuery(gameTournamentsQuery(gameIds));

/** Tournaments you're entered in, just the ids — enough to tell an open
 *  tournament you could join from one you're already part of. */
export const useMyTournamentIds = () => {
  const { player, activeClubId } = useAuth();
  return useQuery(myTournamentIdsQuery(player?.id, activeClubId));
};

/**
 * Your own fixtures still waiting to be played, across every tournament in
 * the active club — the "needs your action" half of the notification bell.
 * A match only counts once both slots are filled: an empty "winner of #3"
 * slot isn't yours to play yet.
 */
export const useMyPendingMatches = () => {
  const { player, activeClubId } = useAuth();
  return useQuery(myPendingMatchesQuery(player?.id, activeClubId));
};

/** Every fixture still to play in a running league — see leagueFixturesQuery. */
export const useLeagueFixtures = () => {
  const { activeClubId } = useAuth();
  return useQuery(leagueFixturesQuery(activeClubId));
};

/** Rows for one insert. The bracket's pointers are client-side uuids, which is
 *  why they can all be written at once. */
const rows = (tournamentId: number, matches: PlannedMatch[]) =>
  matches.map((m) => ({ ...m, tournament_id: tournamentId }));

/** One transaction: see cut_fixtures in sql/schema.sql. */
const cut = async (tournamentId: number, plan: FixturePlan) => {
  await supabase
    .rpc("cut_fixtures", {
      p_tournament: tournamentId,
      p_from: plan.from,
      p_to: plan.to,
      p_fixtures: plan.matches,
      p_drop: plan.drop,
    })
    .throwOnError();
};

export const useManageTournaments = () => {
  const { activeClubId, player } = useAuth();
  const queryClient = useQueryClient();
  const refresh = () => refreshTournaments(queryClient);

  return {
    createTournament: useMutation({
      mutationFn: async (values: TournamentValues) => {
        if (!activeClubId) throw new Error("no active club");

        const { data } = await supabase
          .from("tournaments")
          .insert([{ ...values, club_id: activeClubId }])
          .select()
          .single()
          .throwOnError();

        return data as Tournament;
      },
      // 'open' is the row's birth default, so creating a tournament and opening
      // its entries are the same moment — there is no later transition to hook.
      // Never awaited: whether the club heard about it is not the admin's
      // problem, and push.functions.ts decides who is even eligible.
      onSuccess: (tournament) => {
        refresh();
        void sendPush({
          data: { kind: "tournamentOpen", id: tournament.id },
        }).catch(() => {});
      },
    }),

    updateTournament: useMutation({
      mutationFn: async ({
        id,
        ...values
      }: Partial<TournamentValues> & {
        id: number;
        status?: Tournament["status"];
      }) => {
        await supabase
          .from("tournaments")
          .update(values)
          .eq("id", id)
          .throwOnError();
      },
      onSuccess: refresh,
    }),

    deleteTournament: useMutation({
      mutationFn: async (id: number) => {
        await supabase.from("tournaments").delete().eq("id", id).throwOnError();
      },
      onSuccess: refresh,
    }),

    /** Entering yourself. RLS allows your own player row, or any if you own the club.
     *  A couples tournament takes the partner in the same row — see
     *  tournament_player_pair_guard in sql/schema.sql for what it checks. */
    joinTournament: useMutation({
      mutationFn: async ({
        tournamentId,
        playerId,
        partnerId,
      }: {
        tournamentId: number;
        playerId?: number;
        partnerId?: number;
      }) => {
        const entrant = playerId ?? player?.id;
        if (!entrant) throw new Error("no player");

        await supabase
          .from("tournament_players")
          .insert([
            {
              tournament_id: tournamentId,
              player_id: entrant,
              partner_id: partnerId ?? null,
            },
          ])
          .throwOnError();
      },
      onSuccess: refresh,
    }),

    leaveTournament: useMutation({
      mutationFn: async ({
        tournamentId,
        playerId,
      }: {
        tournamentId: number;
        playerId?: number;
      }) => {
        const entrant = playerId ?? player?.id;
        if (!entrant) throw new Error("no player");

        await supabase
          .from("tournament_players")
          .delete()
          .eq("tournament_id", tournamentId)
          .eq("player_id", entrant)
          .throwOnError();
      },
      onSuccess: refresh,
    }),

    /**
     * A player joining a league that is already running: entered, then drawn
     * against everyone already in it, in fresh rounds after the last.
     *
     * Only a league — a knockout's seats are all spoken for the moment the
     * draw is cut, so a latecomer there is a new tournament, not a new row.
     * Two writes: if the fixtures fail the entrant is in the table with
     * nothing to play, which an admin can fix by removing them; the reverse
     * would leave fixtures against a player the tournament does not have.
     */
    addLateEntrant: useMutation({
      mutationFn: async ({
        tournament,
        playerId,
        partnerId,
      }: {
        tournament: TournamentDetail;
        playerId: number;
        /** A couples league's: the pair enters as one, under playerId. */
        partnerId?: number;
      }) => {
        if (tournament.format !== "league" || tournament.status !== "running")
          throw new Error("not a running league");

        const opponents = tournament.tournament_players
          .map((e) => e.player_id)
          .filter((id) => id !== playerId);
        if (opponents.length === 0) throw new Error("no opponents");

        await supabase
          .from("tournament_players")
          .insert([
            {
              tournament_id: tournament.id,
              player_id: playerId,
              partner_id: partnerId ?? null,
            },
          ])
          .throwOnError();

        const fromRound =
          Math.max(0, ...tournament.tournament_matches.map((m) => m.round)) + 1;

        await supabase
          .from("tournament_matches")
          .insert(
            rows(
              tournament.id,
              buildLateEntry(playerId, opponents, tournament.legs, fromRound),
            ),
          )
          .throwOnError();
      },
      onSuccess: refresh,
    }),

    /**
     * A player out of a running league, and their fixtures with them.
     *
     * `leaveTournament` is the entrant row alone, which is all a tournament
     * still taking entries has. Once the fixtures exist, leaving one behind is
     * a match nobody can play and a name the standings still count — so the
     * whole round robin they were in goes, played fixtures included.
     *
     * The games themselves are left where they are. A frame played in the club
     * happened, it is in the feed and in the Elo board, and a league changing
     * its mind about an entrant does not unplay it — only the fixture that
     * claimed it for the table is deleted.
     *
     * Fixtures first: a stranded entrant is visible and can be removed again,
     * where the reverse leaves fixtures against somebody the tournament does
     * not have.
     */
    removeEntrant: useMutation({
      mutationFn: async ({
        tournament,
        playerId,
      }: {
        tournament: TournamentDetail;
        playerId: number;
      }) => {
        if (tournament.format !== "league")
          throw new Error("only a league can lose an entrant mid-run");

        await supabase
          .from("tournament_matches")
          .delete()
          .eq("tournament_id", tournament.id)
          .or(`p1_id.eq.${playerId},p2_id.eq.${playerId}`)
          .throwOnError();

        await supabase
          .from("tournament_players")
          .delete()
          .eq("tournament_id", tournament.id)
          .eq("player_id", playerId)
          .throwOnError();
      },
      onSuccess: refresh,
    }),

    /** Left the tournament partway: their unplayed matches become walkovers
     *  (see fileWalkovers) and they are skipped when the knockout is cut. */
    setWithdrawn: useMutation({
      mutationFn: async ({
        tournamentId,
        playerId,
        withdrawn,
      }: {
        tournamentId: number;
        playerId: number;
        withdrawn: boolean;
      }) => {
        await supabase
          .from("tournament_players")
          .update({ withdrawn })
          .eq("tournament_id", tournamentId)
          .eq("player_id", playerId)
          .throwOnError();
      },
      onSuccess: refresh,
    }),

    /** A result with no game: the winner set straight onto the fixture. */
    fileWalkovers: useMutation({
      mutationFn: async (walkovers: { id: string; winner_id: number }[]) => {
        // ponytail: one update per match; a handful at most per withdrawal.
        for (const { id, winner_id } of walkovers)
          await supabase
            .from("tournament_matches")
            .update({ winner_id })
            .eq("id", id)
            .throwOnError();
      },
      onSuccess: refresh,
    }),

    /** Admin-only, and only meaningful while entries are still open — RLS
     *  enforces the former, the page's own "open" gate the latter. */
    setPaid: useMutation({
      mutationFn: async ({
        tournamentId,
        playerId,
        paid,
      }: {
        tournamentId: number;
        playerId: number;
        paid: boolean;
      }) => {
        await supabase
          .from("tournament_players")
          .update({ paid })
          .eq("tournament_id", tournamentId)
          .eq("player_id", playerId)
          .throwOnError();
      },
      onSuccess: refresh,
    }),

    /**
     * Cuts the fixtures. `seededIds` is the field strongest first — the caller
     * has the ranking, so it does the seeding. The plan (unpaid out, fixtures,
     * next status) is planStart's; cut_fixtures applies it in one transaction.
     */
    startTournament: useMutation({
      mutationFn: async ({
        tournament,
        seededIds,
      }: {
        tournament: TournamentDetail;
        seededIds: number[];
      }) => {
        const plan = planStart(tournament, seededIds);
        await cut(tournament.id, plan);
        // A double elimination with a single-elimination stage draws that
        // stage once the losers side is decided — see drawKnockout.
        // ponytail: a second write; if it fails the stage keeps the fixed
        // crossing it was generated with, which is still a valid draw.
        if (drawFeeders(plan.matches).length > 1)
          await supabase
            .from("tournaments")
            .update({ ko_draw_pending: true })
            .eq("id", tournament.id)
            .throwOnError();
      },
      onSuccess: refresh,
    }),

    /** The losers side's qualifiers drawn into the single-elimination stage. */
    drawKnockout: useMutation({
      mutationFn: async (tournament: TournamentDetail) => {
        await supabase
          .rpc("draw_knockout", {
            p_tournament: tournament.id,
            p_links: drawLinks(resolveBracket(tournament.tournament_matches)),
          })
          .throwOnError();
      },
      onSuccess: refresh,
    }),

    /** Second half of a group tournament, once every group match has a result. */
    generateKnockout: useMutation({
      mutationFn: (tournament: TournamentDetail) =>
        cut(tournament.id, planKnockout(tournament)),
      onSuccess: refresh,
    }),

    /**
     * A result is a normal game plus a pointer to it, so tournament play lands
     * in the club feed and both rankings without a second score model.
     *
     * Two writes, not one, because the game's id only exists after its insert.
     * If the second fails the game stands on its own and the match can be filed
     * again — the wrong way round would leave a match claiming a game that is
     * not there.
     */
    recordResult: useMutation({
      mutationFn: async ({
        match,
        p1,
        p2,
        p1Score,
        p2Score,
        discipline,
        partners,
      }: {
        match: TournamentMatch;
        p1: Player;
        p2: Player;
        p1Score: number;
        p2Score: number;
        /** The tournament's, not the players' — a tournament is one game. */
        discipline: Discipline;
        /** Each side's partner, in a couples tournament. */
        partners?: { p1: number; p2: number };
      }) => {
        if (!activeClubId) throw new Error("no active club");
        if (p1Score === p2Score)
          throw new Error("a tournament match needs a winner");

        const { data: game } = await supabase
          .from("games")
          .insert([
            {
              club_id: activeClubId,
              mode: partners ? ("doubles" as const) : ("single" as const),
              discipline,
              // The captain sits in the first seat of each side, so the game's
              // winner is the entrant id the fixture expects.
              player_1_id: p1.id,
              player_1b_id: partners?.p1 ?? null,
              player_1_score: p1Score,
              player_2_id: p2.id,
              player_2b_id: partners?.p2 ?? null,
              player_2_score: p2Score,
            },
          ])
          .select()
          .single()
          .throwOnError();

        await supabase
          .from("tournament_matches")
          // winner_id is derived from the game by the database
          // (tournament_matches_derive_winner in sql/schema.sql).
          .update({ game_id: game!.id })
          .eq("id", match.id)
          .throwOnError();
      },
      onSuccess: () => refreshResults(queryClient),
    }),

    /**
     * A game that is already filed, pinned onto the fixture it was: the other
     * half of `recordResult`, for the result that arrived as a normal game and
     * only then turned out to count for the league.
     *
     * The half of that mutation that writes the game is what is missing here,
     * because the game exists — so this is the pointer and nothing else, and a
     * league table is a fixture list read against the games it points at.
     */
    linkGame: useMutation({
      mutationFn: async ({
        matchId,
        gameId,
      }: {
        matchId: string;
        gameId: string;
      }) => {
        // winner_id is derived from the game by the database, and re-derived
        // when the game's score is corrected (tournament_matches_derive_winner in sql/schema.sql).
        await supabase
          .from("tournament_matches")
          .update({ game_id: gameId })
          .eq("id", matchId)
          .throwOnError();
      },
      onSuccess: () => refreshResults(queryClient),
    }),
  };
};
