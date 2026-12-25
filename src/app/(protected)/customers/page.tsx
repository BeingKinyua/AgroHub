"use client";
import {Suspense} from "react";
import {LoadingSkeleton} from "@/components/ui/primitives";
import CustomersWorkspace from "@/components/customers/CustomersWorkspace";
export default function CustomersPage(){return <Suspense fallback={<LoadingSkeleton/>}><CustomersWorkspace/></Suspense>}
