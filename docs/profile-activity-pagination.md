# Profile activity pagination

The profile pages fetch the first page of the active activity tab (Questions or Answers). **Load more** requests the next page without replacing the items already shown. The Skills tab continues to use the skills returned by the profile endpoint. The header totals come from the profile response, not the number of items loaded.

## API

Use the existing profile ID, not the sign-in user ID:

```http
GET /api/profiles/{profileId}/posts/paged?page=1&pageSize=20
GET /api/profiles/{profileId}/comments/paged?page=2&pageSize=20&sortBy=createdAt&order=desc
```

- `page`: starts at 1; defaults to 1.
- `pageSize`: 1–100; defaults to 20.
- `sortBy`: `createdAt` (default), `updatedAt`, or `popularity`.
- `order`: `desc` (default) or `asc`.
- Invalid pagination or sorting values return HTTP 400. A page beyond the end has an empty `data` array and still includes the pagination totals.

Each response contains `data` and a `pagination` object with `currentPage`, `pageSize`, `totalItems`, `totalPages`, `hasNextPage`, and `hasPreviousPage`. A comment can also include `postTitle` when the associated post is visible. The existing routes without `/paged` still return arrays for older clients. Deploy the API before the new client.

## Database rollout

The API's production startup migration creates four indexes concurrently, outside the migration transaction, so the existing API can continue writing posts and comments during the builds. The new API waits for the migration to finish; allow for build time on large tables, or apply the migration with EF ahead of the rollout. Do not wrap it in a transaction. If an interrupted build leaves an invalid index, the migration names it and stops. A database operator should confirm that specific index is invalid, drop it concurrently outside a transaction, and rerun the migration. Completed indexes are reused.

## Smoke test

With a local test profile that has more than 20 visible posts and comments:

1. Open a public profile with the browser network panel open. Verify the Questions tab requests only page 1 of posts, not comments.
2. Select **Load more**. Verify page 2 is appended, with no duplicates, and the header totals do not change.
3. Switch to Answers. Verify the first comments page is requested only now. Switch back to Questions and verify the loaded posts are still available.
4. Open another person's profile, then your own. Verify each list shows the right author's items and has independent pagination.
5. Check a profile without activity. Both tabs should show an empty state without offering **Load more**.
