import { Demo } from "@/components/demos/lazy";
import type { DemoId } from "@/components/demos/types";
import type { ScenarioKey } from "@/components/demos/scenarios/meta";

/**
 * The live product film: the two-pane window on tablet and up, the chat thread in a phone frame on phones.
 * Only the visible one plays (the timeline pauses when out of view).
 */
export function UseCaseDemo({ id, scenario = "a" }: { id: DemoId; scenario?: ScenarioKey }) {
  return (
    <>
      <div className="hidden md:block"><Demo id={id} scenario={scenario} variant="window" /></div>
      <div className="md:hidden"><Demo id={id} scenario={scenario} variant="phone" /></div>
    </>
  );
}
