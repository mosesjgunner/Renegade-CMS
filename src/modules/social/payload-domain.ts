import {
  Campaigns,
  ExternalPosts,
  SocialAccounts,
  SocialApiSpend,
  SocialCalendarEntries,
  SocialDrafts,
  SocialNetworkVariants,
  SocialPublishAttempts,
  SocialQueueItems,
  SocialSavedQueries,
  SocialWorkItems,
} from '../../collections/Social'
import type { DomainDefinition } from '../core/payload-domains'
import { socialTasks } from './tasks'

export const socialDomain: DomainDefinition = {
  id: 'social',
  collections: [
    SocialAccounts,
    SocialDrafts,
    SocialNetworkVariants,
    SocialQueueItems,
    SocialPublishAttempts,
    ExternalPosts,
    Campaigns,
    SocialCalendarEntries,
    SocialWorkItems,
    SocialSavedQueries,
    SocialApiSpend,
  ],
  tasks: socialTasks,
}
