# UX-06 form inventory

Baseline: main `c42884ebf53d20c4872322601572194c0b4ab4b9` plus UX-06 changes. A TypeScript syntax-tree scan found **69 native form declarations across 51 source files**. This is a coverage map, not an accessibility pass: conditionally rendered instances, Payload-generated collection/global fields, and standalone inline configuration controls do not appear as native form declarations.

| Surface | Form declaration lines |
| --- | --- |
| `src/app/(frontend)/calendar/page.tsx` | 62 |
| `src/app/(frontend)/checkout/test/[reference]/page.tsx` | 69 |
| `src/app/(frontend)/events/page.tsx` | 50 |
| `src/app/(frontend)/forums/[forumSlug]/page.tsx` | 99 |
| `src/app/(frontend)/login/page.tsx` | 171, 217 |
| `src/app/(frontend)/member-auth/page.tsx` | 123, 181 |
| `src/app/(frontend)/members/settings/page.tsx` | 355 |
| `src/app/(frontend)/messages/page.tsx` | 196, 357 |
| `src/app/(frontend)/search/page.tsx` | 111 |
| `src/app/(frontend)/setup/setup-form.tsx` | 423 |
| `src/app/(frontend)/store/page.tsx` | 114 |
| `src/app/(frontend)/studio/[showId]/HostStage.tsx` | 278 |
| `src/app/(frontend)/studio/[showId]/LiveSettingsPanel.tsx` | 211 |
| `src/app/(frontend)/studio/[showId]/StudioWorkspace.tsx` | 654, 1089 |
| `src/app/(frontend)/studio/catalog-release/page.tsx` | 90 |
| `src/app/(frontend)/studio/create/live/page.tsx` | 34 |
| `src/app/(frontend)/studio/create/upload/page.tsx` | 71 |
| `src/app/(frontend)/subscribe/page.tsx` | 45 |
| `src/app/(frontend)/subscribe/preferences/page.tsx` | 24 |
| `src/modules/admin/AudienceCommandCenter.tsx` | 740 |
| `src/modules/admin/CommunityModerationCenter.tsx` | 305 |
| `src/modules/admin/EarnCenter.tsx` | 159 |
| `src/modules/admin/EmailComposer.tsx` | 2032 |
| `src/modules/admin/GuidedOperationsPanel.tsx` | 239 |
| `src/modules/admin/MediaCommandCenter.tsx` | 846 |
| `src/modules/admin/MediaLibraryClient.tsx` | 424, 478, 794 |
| `src/modules/admin/PublishingCenter.tsx` | 123 |
| `src/modules/admin/RedirectManager.tsx` | 263, 482 |
| `src/modules/admin/RefundOperations.tsx` | 250 |
| `src/modules/admin/ReleaseCenter.tsx` | 1636, 1864, 2152, 2266 |
| `src/modules/admin/ScheduleContentAction.tsx` | 50 |
| `src/modules/admin/StaffInvitations.tsx` | 103 |
| `src/modules/admin/TelemetryCommandCenter.tsx` | 908, 944 |
| `src/modules/audience/PublicForm.tsx` | 61 |
| `src/modules/commerce/AddToCartControl.tsx` | 145 |
| `src/modules/commerce/CartView.tsx` | 627, 738 |
| `src/modules/commerce/CommerceBlocks.tsx` | 249 |
| `src/modules/commerce/DonationForm.tsx` | 129 |
| `src/modules/community/ForumThreadComposer.tsx` | 97 |
| `src/modules/community/ForumThreadView.tsx` | 505, 576 |
| `src/modules/community/MemberDirectory.tsx` | 51 |
| `src/modules/community/ProfileRelationshipActions.tsx` | 133 |
| `src/modules/community/RoomView.tsx` | 93, 503, 548, 794 |
| `src/modules/community/components/CommentSection.tsx` | 373, 558 |
| `src/modules/community/components/CommunitySearch.tsx` | 37 |
| `src/modules/community/components/PollCard.tsx` | 107 |
| `src/modules/creator-studio/CreatorWorkspace.tsx` | 154, 191 |
| `src/modules/creator-studio/ExternalVideoWorkspace.tsx` | 189 |
| `src/modules/creator-studio/PortfolioWorkspace.tsx` | 450 |
| `src/modules/live-media/DestinationControls.tsx` | 142 |
| `src/modules/presentation/themes/components.tsx` | 413 |

- Generated admin CRUD/configuration: use the registered collections and globals in `src/payload.config.ts` and `src/modules/core` as the separate schema inventory. Do not replace their canonical validators with client-only rules.
- This change exercises live settings (including sign-in interruption, duplicate submission and incomplete acknowledgements) and upgrades redirect create/edit feedback. Preserve the existing redirect deletion review. Date/time, currency, file-upload and provider forms remain separate journeys; this inventory does not claim they passed UX-06.
- Sign-in recovery keeps input only in the open live settings tab. Refreshing or closing it removes the draft. Do not persist the stream password to browser storage. A return from sign-in does not automatically save.
