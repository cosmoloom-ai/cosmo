import { reasonText, t, tf } from '../i18n'

export type IntegrationErrorKind =
  /** No credential is saved for this service. */
  | 'not_connected'
  /** The service refused the credential. */
  | 'unauthorized'
  /** Not there, or not visible to this account. */
  | 'not_found'
  /** The service answered with an error. */
  | 'api'
  /** No answer came (DNS, TLS, time limit). */
  | 'network'
  /** The answer is not what the API documents. */
  | 'parse'
  /** A local tool (`glab`, the keychain) is missing or failed. */
  | 'tool'

/** Why a call to a tracker or forge failed; `message` is one line for the user, `detail` what the service said. */
export class IntegrationError extends Error {
  constructor(
    readonly kind: IntegrationErrorKind,
    readonly detail = '',
    /** The HTTP status, when there was one. */
    readonly status: number | null = null
  ) {
    super(describe(kind, detail))
    this.name = 'IntegrationError'
  }
}

function describe(kind: IntegrationErrorKind, detail: string): string {
  switch (kind) {
    case 'not_connected':
      return t('integrations.not_connected')
    case 'unauthorized':
      return detail ? tf('integrations.unauthorized_detail', { detail }) : t('integrations.unauthorized')
    case 'not_found':
      return t('integrations.not_found')
    case 'network':
      return tf('integrations.network', { detail: reasonText(detail) })
    case 'parse':
      return tf('integrations.unexpected', { detail: reasonText(detail) })
    default:
      return detail
  }
}
