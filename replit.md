# Optimus Library Management System

## Overview
Full-stack web application for managing one or more libraries: students, seats,
shifts, subscriptions, payments, expenses, and reports. Multi-tenant: a single
super-admin can manage multiple libraries; each library has its own admin and users.

## Stack
- Node.js + Express (TypeScript, tsx for dev)
- Vite + React 18 + Wouter (router) + Tanstack Query
- Tailwind CSS + Radix UI / shadcn-style components
- Drizzle ORM + PostgreSQL (Replit-managed)
- bcryptjs for password hashing, express-session + connect-pg-simple

## Run
- `npm run dev` — starts Express + Vite in middleware mode on `PORT` (default 5000)
- `npm run db:push -- --force` — sync schema additions

## Default credentials
- Username: `superadmin` / Password: `admin123` (super_admin, no library)
- Per-library users created via the User Management page

## Routes
- Public: `/` (landing page), `/login`
- Authenticated: `/dashboard`, `/manage-students`, `/manage-subscriptions`,
  `/seat-management`, `/active-shifts`, `/expense-tracker`, `/revenue-tracker`,
  `/reports`, `/register-student`, `/user-management`, `/access-management`
- Super-admin only: `/library-onboarding`, `/library-subscriptions`

## Recent changes
- Bug fix (`server/storage.ts > updateStudent`): plan start/end dates now
  persist even when the user does not change the seat. The dates update was
  previously skipped because the early `return` for the no-seat-change branch
  ran before the subscription update.
- Bug fix (`client/src/pages/ManageStudents.tsx`): renew now POSTs to
  `/api/subscriptions/{subscription.id}/renew` instead of the wrong
  `/api/subscriptions/renew/{studentId}` (the old URL hit the SPA catch-all
  and returned a 200 HTML page, so renews silently failed).
- Landing page (`client/src/pages/Home.tsx`): rebranded to **Optimus Library
  Management System**, with a clear "Sign In" CTA that routes to `/login`.
- Per-library subscriptions (super-admin only):
  - New columns `subscription_start_date`, `subscription_end_date` on
    `libraries`.
  - Routes: `PATCH /api/libraries/:id/subscription`,
    `POST /api/libraries/:id/subscription/renew`.
  - Login route blocks non-super-admin users when their library is inactive
    or when its `subscription_end_date` has passed.
  - New page `client/src/pages/ManageLibrarySubscriptions.tsx` to manage
    dates and renew, plus a sidebar entry visible only to the super admin.
