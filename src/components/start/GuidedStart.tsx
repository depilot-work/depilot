import { getShelf } from "@/lib/data/thinkTank";
import { startItems } from "@/lib/start/items";
import { StartWizard } from "./StartWizard";

// The newcomer wizard in the Hero (task_243). The composer shows once the Think Tank shelf carries
// strategy profiles (the factory publishes them); until then only a #start link opens the dialog.
export async function GuidedStart() {
  const shelf = await getShelf();
  const items = shelf.fresh === "hidden" ? [] : startItems(shelf.strategies);
  return <StartWizard items={items} inline={items.length > 0} />;
}
