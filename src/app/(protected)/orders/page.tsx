import { PersistentOrdersWorkspace } from "@/components/orders/PersistentOrdersWorkspace";
import {ModuleDocumentsShell} from "@/components/documents/ModuleDocumentsShell";

export default function Page() {
  return <ModuleDocumentsShell module="orders"><PersistentOrdersWorkspace /></ModuleDocumentsShell>;
}
