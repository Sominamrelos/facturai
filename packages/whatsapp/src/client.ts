import type { WhatsAppOutboundMessage, WhatsAppReplyButton, WhatsAppSender } from "./types";

export interface WhatsAppCloudClientOptions {
  accessToken: string;
  phoneNumberId: string;
  apiVersion?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Cliente oficial para Meta WhatsApp Cloud API (Graph API v22.0).
 * Soporta texto, botones interactivos de confirmación y subida/envío de PDFs fiscales.
 */
export class WhatsAppCloudClient implements WhatsAppSender {
  private readonly accessToken: string;
  private readonly phoneNumberId: string;
  private readonly apiVersion: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: WhatsAppCloudClientOptions) {
    this.accessToken = options.accessToken;
    this.phoneNumberId = options.phoneNumberId;
    this.apiVersion = options.apiVersion ?? "v22.0";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private get messagesUrl(): string {
    return `https://graph.facebook.com/${this.apiVersion}/${this.phoneNumberId}/messages`;
  }

  private get mediaUrl(): string {
    return `https://graph.facebook.com/${this.apiVersion}/${this.phoneNumberId}/media`;
  }

  private async postJson(url: string, body: Record<string, unknown>): Promise<void> {
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Meta WhatsApp API respondió HTTP ${res.status}: ${errText}`);
    }
  }

  async sendText(to: string, body: string): Promise<void> {
    await this.postJson(this.messagesUrl, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { body, preview_url: false },
    });
  }

  async sendInteractiveButtons(params: {
    to: string;
    header?: string;
    body: string;
    footer?: string;
    buttons: WhatsAppReplyButton[];
  }): Promise<void> {
    const interactive: Record<string, unknown> = {
      type: "button",
      body: { text: params.body },
      action: {
        buttons: params.buttons.slice(0, 3).map((b) => ({
          type: "reply",
          reply: {
            id: b.id,
            // Límite oficial de Meta: 20 caracteres en título de botón
            title: b.title.slice(0, 20),
          },
        })),
      },
    };

    if (params.header) {
      interactive.header = { type: "text", text: params.header.slice(0, 60) };
    }
    if (params.footer) {
      interactive.footer = { text: params.footer.slice(0, 60) };
    }

    await this.postJson(this.messagesUrl, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: params.to,
      type: "interactive",
      interactive,
    });
  }

  async sendPdfDocument(params: {
    to: string;
    filename: string;
    caption: string;
    pdfBuffer: Buffer;
  }): Promise<void> {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", "application/pdf");
    form.append(
      "file",
      new Blob([new Uint8Array(params.pdfBuffer)], { type: "application/pdf" }),
      params.filename,
    );

    const uploadRes = await this.fetchImpl(this.mediaUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
      },
      body: form,
    });

    if (!uploadRes.ok) {
      const errText = await uploadRes.text().catch(() => "");
      throw new Error(`Error subiendo PDF a Meta Media API (HTTP ${uploadRes.status}): ${errText}`);
    }

    const uploaded = (await uploadRes.json()) as { id?: string };
    if (!uploaded.id) {
      throw new Error("Meta Media API no devolvió media id.");
    }

    await this.postJson(this.messagesUrl, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: params.to,
      type: "document",
      document: {
        id: uploaded.id,
        filename: params.filename,
        caption: params.caption,
      },
    });
  }
}

/**
 * Sender en memoria usado para tests automatizados y para el simulador local de WhatsApp en la web.
 */
export class InMemoryWhatsAppSender implements WhatsAppSender {
  readonly sent: WhatsAppOutboundMessage[] = [];

  async sendText(to: string, body: string): Promise<void> {
    this.sent.push({ kind: "text", to, body });
  }

  async sendInteractiveButtons(params: {
    to: string;
    header?: string;
    body: string;
    footer?: string;
    buttons: WhatsAppReplyButton[];
    draftId?: string;
  }): Promise<void> {
    this.sent.push({
      kind: "interactive_buttons",
      to: params.to,
      header: params.header,
      body: params.body,
      footer: params.footer,
      buttons: params.buttons,
      draftId: params.draftId,
    });
  }

  async sendPdfDocument(params: {
    to: string;
    filename: string;
    caption: string;
    pdfBuffer: Buffer;
    comprobanteId?: string;
  }): Promise<void> {
    this.sent.push({
      kind: "document",
      to: params.to,
      filename: params.filename,
      caption: params.caption,
      comprobanteId: params.comprobanteId,
      pdfBytesLength: params.pdfBuffer.byteLength,
    });
  }
}
