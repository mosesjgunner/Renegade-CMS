'use client'

import { NETWORK_REFERENCE, networkDeliveryLabel } from '../social/network-reference'

/**
 * ACQ-01G: the network capability & limits reference salvaged from
 * the retired `/social-studio` preview route, living in the Social
 * Command Center. Values come from `network-reference.ts`, whose
 * unit test pins every row to the coded adapters' declared
 * capabilities and the runtime resolver's declared delivery posture —
 * the table cannot drift from what delivery actually does.
 */
export default function NetworkReferencePanel() {
  return (
    <details
      data-testid="network-reference-panel"
      style={{
        backgroundColor: '#ffffff',
        borderRadius: '12px',
        border: '1px solid #e5e7eb',
        padding: '16px',
        marginTop: '24px',
      }}
    >
      <summary style={{ fontSize: '14px', fontWeight: 600, color: '#111827', cursor: 'pointer' }}>
        Network Reference — character limits &amp; delivery posture
      </summary>
      <p style={{ fontSize: '12px', color: '#6b7280', margin: '8px 0 12px 0' }}>
        Every destination the distribution machinery knows, including networks with no connected
        account. Limits and posture are pinned to the adapters&apos; declared capabilities; a
        connection-gated network delivers by API only for a verified connection and is an honest
        manual handoff otherwise.
      </p>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
          <thead>
            <tr style={{ textAlign: 'left', color: '#374151' }}>
              <th style={{ padding: '6px 8px', borderBottom: '1px solid #e5e7eb' }}>Network</th>
              <th style={{ padding: '6px 8px', borderBottom: '1px solid #e5e7eb' }}>
                Character limit
              </th>
              <th style={{ padding: '6px 8px', borderBottom: '1px solid #e5e7eb' }}>Delivery</th>
              <th style={{ padding: '6px 8px', borderBottom: '1px solid #e5e7eb' }}>Notes</th>
            </tr>
          </thead>
          <tbody>
            {NETWORK_REFERENCE.map((entry) => (
              <tr key={entry.network} data-testid={`network-reference-${entry.network}`}>
                <td
                  style={{
                    padding: '6px 8px',
                    borderBottom: '1px solid #f3f4f6',
                    fontWeight: 600,
                    color: '#111827',
                  }}
                >
                  {entry.displayName}
                </td>
                <td style={{ padding: '6px 8px', borderBottom: '1px solid #f3f4f6' }}>
                  {entry.textLimit === null ? 'No fixed limit' : entry.textLimit.toLocaleString()}
                </td>
                <td style={{ padding: '6px 8px', borderBottom: '1px solid #f3f4f6' }}>
                  {networkDeliveryLabel(entry.delivery)}
                </td>
                <td style={{ padding: '6px 8px', borderBottom: '1px solid #f3f4f6' }}>
                  {entry.note ?? ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
