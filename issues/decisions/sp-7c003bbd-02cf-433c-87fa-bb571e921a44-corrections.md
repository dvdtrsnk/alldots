# Decision: a space lost during a read, and a refused move

Question: building `sp-7c003bbd-02cf-433c-87fa-bb571e921a44` (12/07, thr_qwypjkzi3i) found five points its record does not say. The controller agreed. Read at `0b06c343f`.

- **The personal schema** comes as a parameter `collections` (chosen). *Make it from the api inside the class* is rejected: the class has no api, only `TenantReads`, which hides it.
- **A space lost during a read** gives a failure, and the catalog neither lists nor learns it (chosen). *Keep an answer that arrived* is rejected: `HomeSDK` has told `ItemTenants` to forget the space
  by then, and a late `learn` would bring it back.
- **The change bus of `from` is raised again** (chosen). `AuthenticatedApi.send` announces a write before it returns, so a screen that reads at once still finds the old tenant. *Learn before the
  request* is rejected: a refused move would have taught a wrong tenant.
- **A refused move reads the role again** (chosen). `SpaceMembership.refused` takes `space_read_only` as the end of writing in the space the request went to, and in a move the target may be the space
  that refused. *Leave that answer out for this route* is rejected: the source may be the one that refused.
- **Touches**: `ItemsApi.kt` and `WorkKeys.kt`, for the page constants and the key `tags`.

12/08 to 12/13 and 12/24 repeat none of the changed sentences: they name `TenantReads.send`, the merged catalog and `ItemMoveRepository` only as something they use. 12/08 puts the batch below `send`,
whose rule for a lost space stays.

## Exact changes

Line breaks inside a quote are written as `⏎`.

`issues/items/sp-7c003bbd-02cf-433c-87fa-bb571e921a44.md`:

- ````` nothing throws but a cancellation.⏎ ````` became ````` nothing throws but a cancellation. The answer of a space the device lost while its request was out is a failure.⏎ `````
- ````` reads: TenantReads, tenants: ItemTenants) : CatalogRepository` ````` became ````` reads: TenantReads, tenants: ItemTenants, collections: CollectionReads) : CatalogRepository` `````
- ````` (`schema()` of `HttpCollectionReads` over the personal api; without it `null`) ````` became ````` (`collections.schema()`, where `collections` is `HttpCollectionReads` over the personal api; without it `null`) `````
- ````` A shared tenant that fails is left out.⏎ ````` became ````` A shared tenant that fails is left out. So is a space that is lost after it answered, while other tenants are still read: its projects are neither listed nor learned.⏎ `````
- ````` the api of `from` announces its write as every write does; the repository also raises the change bus of `to`.⏎ ````` became ````` the api of `from` announces its write as every write does, but before the new tenant is learned. So after it learned it the repository raises the change bus of `from` again and that of `to`.⏎- A `space_read_only` refusal of a move from a space reads the role of that space again from the server (`SpaceAccess.refreshFromServer`). **Trap:** the api takes such a refusal as the end of what the member may write in the space it asked, while the space of the target may have refused.⏎ `````
- ````` `SpaceRoutes.kt`; tests `SpaceApiTest.kt` ````` became ````` `SpaceRoutes.kt`, `ItemsApi.kt` (the constants of the page size and the limit become visible), `WorkKeys.kt` (`TAGS`); tests `SpaceApiTest.kt` `````
- ````` again after the space was lost and joined.⏎- `MergedCatalogRepositoryTest` ````` became ````` again after the space was lost and joined; a space lost while its request is out answers a failure.⏎- `MergedCatalogRepositoryTest` `````
- `````   - a tenant that fails is left out, a failed personal read fails; ````` became `````   - a tenant that fails is left out, a failed personal read fails; a space lost after its first page, while another tenant's second page is out, is neither listed nor learned; `````
- ````` after `200` the change buses of `from` and `to` each emit, after `202` that of `to` does not; ````` became ````` after `200` the change buses of `from` and `to` each emit when `ItemTenants` already names the new tenant, after `202` that of `to` does not; a `space_read_only` refusal of a move from a space whose member may write leaves them able to write there; `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
