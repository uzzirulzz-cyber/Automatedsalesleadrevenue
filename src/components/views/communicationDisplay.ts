import React from 'react';
import { Mail, MessageCircle, Phone, Video } from 'lucide-react';
import type { CommunicationChannel, CommunicationProviderStatus } from '../../types';

export const CHANNEL_LABELS: Record<CommunicationChannel, string> = {
  email: 'Email',
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  voice: 'Voice',
};

export const CHANNEL_ICONS: Record<CommunicationChannel, React.FC<{ className?: string }>> = {
  email: Mail,
  whatsapp: MessageCircle,
  sms: Phone,
  voice: Video,
};

export const STATUS_LABELS: Record<CommunicationProviderStatus, string> = {
  connected: 'Connected',
  authenticated: 'Authenticated',
  approved: 'Approved',
  operational: 'Operational',
  failed: 'Failed',
  awaiting_configuration: 'Awaiting configuration',
};
