export type FaceChallengePurpose = 'enroll' | 'verify'

export interface FaceChallenge {
  id: string
  purpose: FaceChallengePurpose
  instructions: ['center', 'turn_left', 'turn_right'] | ['center', 'turn_right', 'turn_left']
  expiresAt: string
}

export interface FaceTemplateRecord {
  user_id: string
  encrypted_template: string
  encryption_nonce: string
  encryption_tag: string
  encryption_key_version: string
  model_version: string
  consent_version: string
  consented_at: string
  enrolled_at: string
  updated_at: string
  last_verified_at: string | null
}
