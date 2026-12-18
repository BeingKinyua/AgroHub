# AgroHub BOS

AgroHub is an internal business operating system for Agro-Deliveries Kenya. It brings customer orders, supplier sourcing, warehouse stock, delivery runs, and accounts into one workspace. The app uses Next.js, React, TypeScript, and Tailwind CSS.

## Run locally

Use **Node.js 22 or later** and npm. Run these commands from the repository root.

```sh
npm install
npm run dev
```

Open [AgroHub on localhost](http://localhost:3000). The persistent operational modules require local Supabase with the latest migrations, an active invited user profile and the correct database permissions. Historical demo screens in other modules may still offer sample data for UI exploration.

### Environment variables

Copy [`.env.example`](.env.example) to `.env.local` and configure the local Supabase URL and publishable/anon key, plus server-side secrets only where required. Run `npx supabase start` and `npx supabase migration up` for the local schema. **Never place a service-role key in the browser or a `NEXT_PUBLIC_` variable.** To enable optional Gemini shift briefs, set `GEMINI_API_KEY` privately. Keep secrets in `.env.local` rather than Git.

## Core workflows

- **Orders and sourcing.** Create persisted customer orders, reserve/pick warehouse stock, and create direct supplier purchase requests and verified collections. See the remaining source-attributed demand per order line.
- **Suppliers and purchasing.** Manage supplier profiles and quoted prices. Create itemized purchase orders, record partial collections or warehouse receipts at actual cost, and track the associated supplier payables.
- **Fulfillment and deliveries.** Pack verified picked/collected goods, assign drivers and vehicles, dispatch source-linked quantities, record customer proof of delivery, resolve discrepancies, and create accepted-quantity billing handoffs for a later invoice posting phase.
- **Accounts and reporting.** Review customer receivables, supplier payables, and recorded payments. Filter billing reports by issue date and export the invoice list.

**Persistence status:** Inventory, authenticated customer-order creation, mixed warehouse/direct sourcing, picked-source attribution, packing, fleet assignment, dispatch, customer POD and verified accepted-quantity billing **handoffs** are now backed by Supabase transactions on the `feature/phase-3-fulfillment` branch. These operations survive reload and create audit entries. The standalone Finance/Invoices/Payments screens and some other business screens still contain legacy in-memory demonstration logic. **Billing handoffs are not yet issued invoices.** Phase 3E will connect them to accounts receivable, actual invoices and payment reconciliation. Follow [Phase 3D implementation](docs/PHASE_3D_END_TO_END_FULFILLMENT.md) for precise workflows, testing and known limitations.

## Checks and build

| Command | Purpose |
| --- | --- |
| `npm test` | Run the business-rule regression suite. |
| `npm run lint` | Type-check the project. |
| `npm run build` | Compile the production build. Next.js fetches the configured Google Fonts during the build. |
| `npm start` | Serve the compiled build on port 3000. |

## Project layout

- [`src/app/`](src/app/) contains workspace pages and API routes.
- [`src/components/`](src/components/) contains the app shell and shared UI components.
- [`src/lib/services/`](src/lib/services/) contains the business state provider, seeded data, rules, and tests.
- [`src/lib/permissions/rbac.ts`](src/lib/permissions/rbac.ts) defines roles and permissions.
- [`src/types/domain/`](src/types/domain/) contains business record types.
- [`supabase/migrations/`](supabase/migrations/) contains the database schema and row-level security policies.
