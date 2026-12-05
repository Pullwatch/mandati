# STATUS-K1

## Done
- Step 1: mock catalogs `services/merchants/data/{pharmacy,grocery,tech}.json`, 30 items each (3 out of stock per shop), shape `{merchantId, currency, source:"mock", products[]}`. SKUs/names/prices from shared fixtures match (one-off validation script).

## Next
- K1 step 2: TBC simulator.
- Later steps: add price jump and poisoned descriptions (catalogs are clean now).

## Blocked

## Needed from the other side
- Luka (docs/API.md Merchants, still draft): `kutaisi-market` (:5003) catalog is the tech shop with item category `electronics`; the table says `other`. Confirm so the table and DECISIONS.md can be updated.
