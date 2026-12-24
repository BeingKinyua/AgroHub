import { Phase3DWorkbench } from "@/components/fulfillment/Phase3DWorkbench";
import {ModuleDocumentsShell} from "@/components/documents/ModuleDocumentsShell";

export default function Page(){
 return <ModuleDocumentsShell module="fulfillment"><Phase3DWorkbench section="fulfillment" /></ModuleDocumentsShell>;
}
