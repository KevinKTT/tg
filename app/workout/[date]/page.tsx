import Link from "next/link";
import { notFound } from "next/navigation";
import { DayBuilder } from "@/components/day-builder";
import { GeneratePanel } from "@/components/generate-panel";
import { WorkoutCard } from "@/components/workout-card";
import { formatLong, isISODate } from "@/lib/dates";
import { getDay, getScores, listEquipment, listMovements, listPrs } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function WorkoutPage({ params }: { params: Promise<{ date: string }> }) {
  const { date } = await params;
  if (!isISODate(date)) notFound();
  const day = getDay(date);
  const scores = day ? getScores(day.id) : [];
  const equipment = listEquipment();
  return (
    <>
      <div className="page-head">
        <div>
          <p className="kicker">
            <Link href="/calendar">Calendar</Link>
          </p>
          <h1>{formatLong(date)}</h1>
        </div>
      </div>
      {day ? (
        <>
          <WorkoutCard
            day={day}
            scores={scores}
            prs={listPrs()}
            movements={listMovements()}
            equipment={equipment}
          />
          <GeneratePanel date={date} hasWorkout scoreCount={scores.length} />
        </>
      ) : (
        <>
          <GeneratePanel date={date} hasWorkout={false} />
          <DayBuilder
            key={date}
            date={date}
            title=""
            stimulus=""
            parts={[]}
            equipment={equipment}
            scores={[]}
            hasWorkout={false}
            defaultOpen
          />
        </>
      )}
    </>
  );
}
