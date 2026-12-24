"use client";
import {Suspense} from "react";
import {LoadingSkeleton} from "@/components/ui/primitives";
import CustomersWorkspace from "@/components/customers/CustomersWorkspace";
import {ModuleDocumentsShell} from "@/components/documents/ModuleDocumentsShell";
export default function CustomersPage(){return <Suspense fallback={<LoadingSkeleton/>}><ModuleDocumentsShell module="customers"><CustomersWorkspace/></ModuleDocumentsShell></Suspense>}
