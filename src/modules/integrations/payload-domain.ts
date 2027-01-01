import {
  ApiClients,
  ApiRequestRecords,
  ExtensionCommerceDeliveries,
  ExtensionCommerceEntitlements,
  ExtensionCommerceFacts,
  ExtensionCommerceOrders,
  ExtensionCommerceOutbox,
  ExtensionCustomRecords,
  ExtensionRecords,
  ExtensionSurfacePlacements,
  ExtensionWorkflowRuns,
  ExtensionWorkflowSubscriptions,
  IntegrationAuditEvents,
  WebhookDeliveries,
  WebhookSubscriptions,
} from '../../collections/Integrations'
import type { DomainDefinition } from '../core/payload-domains'
import {
  AiConnections,
  AiCredentials,
  AiEditRequests,
  AiEditSpendLedger,
  AiProposals,
} from '../../collections/Ai'

export const integrationsDomain: DomainDefinition = {
  id: 'integrations',
  description: 'Versioned external-app, automation, and agent boundary.',
  collections: [
    ApiClients,
    ApiRequestRecords,
    ExtensionRecords,
    ExtensionSurfacePlacements,
    ExtensionCustomRecords,
    ExtensionWorkflowSubscriptions,
    ExtensionWorkflowRuns,
    // EXTENSION-PRO A09: the commerce bridge's facts, orders, ledger,
    // outbox and delivery rows.
    ExtensionCommerceFacts,
    ExtensionCommerceOrders,
    ExtensionCommerceEntitlements,
    ExtensionCommerceOutbox,
    ExtensionCommerceDeliveries,
    WebhookSubscriptions,
    WebhookDeliveries,
    IntegrationAuditEvents,
    AiConnections,
    AiCredentials,
    AiProposals,
    AiEditRequests,
    AiEditSpendLedger,
  ],
}
