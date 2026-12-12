# Manual data fixes — RUN ONLY AFTER AGHIL APPROVES

These scripts correct old rows in the production database. They are **not** migrations and are
not applied by any deploy. Each one starts with a read-only preview (`SELECT`) so the affected rows
can be checked first, then does its change inside a transaction.

Run them one at a time in the Supabase SQL editor, only after Aghil has approved, and check the
preview output before running the `UPDATE` part.
