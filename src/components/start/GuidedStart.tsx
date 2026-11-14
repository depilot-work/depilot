import { getShelf } from "@/lib/data/thinkTank";
import { startItems } from "@/lib/start/items";
import { HeroChat } from "./HeroChat";
import { StartWizard } from "./StartWizard";

// The newcomer entry in the Hero: the chat (task_255) and, behind it, the four-question strategy picker
// (task_243). The picker is offered once the Think Tank shelf carries strategy profiles; a #start link opens
// it either way (to preview it before the factory publishes).
export async function GuidedStart() {
  const shelf = await getShelf();
  const items = shelf.fresh === "hidden" ? [] : startItems(shelf.strategies);
  return (
    <>
      <HeroChat wizard={items.length > 0} />
      <StartWizard items={items} inline={false} />
    </>
  );
}
