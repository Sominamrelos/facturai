export interface WhatsAppTextEvent {
  kind: "text";
  messageId: string;
  from: string;
  profileName?: string;
  text: string;
  timestamp: string;
}

export interface WhatsAppButtonReplyEvent {
  kind: "button_reply";
  messageId: string;
  from: string;
  profileName?: string;
  buttonId: string;
  buttonTitle: string;
  timestamp: string;
}

export type WhatsAppInboundEvent = WhatsAppTextEvent | WhatsAppButtonReplyEvent;

export interface WhatsAppReplyButton {
  id: string;
  title: string;
}

export type WhatsAppOutboundMessage =
  | {
      kind: "text";
      to: string;
      body: string;
    }
  | {
      kind: "interactive_buttons";
      to: string;
      header?: string;
      body: string;
      footer?: string;
      buttons: WhatsAppReplyButton[];
      draftId?: string;
    }
  | {
      kind: "document";
      to: string;
      filename: string;
      caption: string;
      comprobanteId?: string;
      pdfBytesLength: number;
    };

export interface WhatsAppSender {
  sendText(to: string, body: string): Promise<void>;
  sendInteractiveButtons(params: {
    to: string;
    header?: string;
    body: string;
    footer?: string;
    buttons: WhatsAppReplyButton[];
    draftId?: string;
  }): Promise<void>;
  sendPdfDocument(params: {
    to: string;
    filename: string;
    caption: string;
    pdfBuffer: Buffer;
    comprobanteId?: string;
  }): Promise<void>;
}
