import { createUsersCollection } from '../../collections/Users'
import {
  EditorialAssignments,
  EditorialComments,
  EditorialDiscussions,
  TeamAuditEvents,
  TeamInvitations,
  TeamMemberships,
  RealtimeEvents,
  RealtimePresence,
  WorkConversations,
  WorkMessages,
} from '../../collections/Collaboration'
import {
  Authors,
  Brands,
  IdentityAuditEvents,
  IdentityTokens,
  LinkedIdentities,
  MemberInviteJoins,
  MemberInvites,
  MemberRecoveryCodes,
  Members,
  MemberSessions,
  MemberSiteRoles,
  Profiles,
  Publications,
  Relationships,
  Spaces,
} from '../../collections/Identity'
import { EnterpriseIdpConnections, EnterpriseIdpCredentials } from '../../collections/EnterpriseIdp'
import { RenegadeIdTrustedIssuers } from '../../collections/RenegadeIdTrust'
import type { AppConfig } from '../core/config'
import type { DomainDefinition } from '../core/payload-domains'

export function identityDomain(config: AppConfig): DomainDefinition {
  return {
    id: 'identity',
    collections: [
      createUsersCollection(config),
      Brands,
      Members,
      LinkedIdentities,
      MemberSessions,
      IdentityTokens,
      MemberInviteJoins,
      MemberInvites,
      MemberRecoveryCodes,
      IdentityAuditEvents,
      EnterpriseIdpConnections,
      EnterpriseIdpCredentials,
      RenegadeIdTrustedIssuers,
      MemberSiteRoles,
      Profiles,
      Spaces,
      Authors,
      Publications,
      Relationships,
      TeamMemberships,
      TeamInvitations,
      TeamAuditEvents,
      EditorialAssignments,
      EditorialDiscussions,
      EditorialComments,
      WorkConversations,
      WorkMessages,
      RealtimeEvents,
      RealtimePresence,
    ],
  }
}
