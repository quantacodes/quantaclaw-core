/**
 * Admin Alert Service
 *
 * Sends notifications to admins via Telegram for important events.
 */

export interface AlertContext {
  alertTelegramBotToken?: string;
  alertTelegramChatId?: string;
}

/**
 * Send a Telegram alert to admin
 */
export async function sendAlert(
  message: string,
  ctx: AlertContext
): Promise<boolean> {
  const { alertTelegramBotToken, alertTelegramChatId } = ctx;

  if (!alertTelegramBotToken || !alertTelegramChatId) {
    console.log(`[ALERT] ${message}`);
    return false;
  }

  try {
    const url = `https://api.telegram.org/bot${alertTelegramBotToken}/sendMessage`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: alertTelegramChatId,
        text: message,
        parse_mode: 'HTML',
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      console.error('Failed to send Telegram alert:', error);
      return false;
    }

    return true;
  } catch (err) {
    console.error('Error sending Telegram alert:', err);
    return false;
  }
}

/**
 * Alert when data reconciliation finds issues
 */
export async function alertReconciliationIssues(
  issues: Array<{ type: string; severity: string; customerId: string; message: string }>,
  ctx: AlertContext
): Promise<void> {
  const errorCount = issues.filter(i => i.severity === 'error').length;
  const warningCount = issues.filter(i => i.severity === 'warning').length;

  const message = `🚨 <b>Data Reconciliation Alert</b>

Found ${issues.length} issues:
• ${errorCount} errors
• ${warningCount} warnings

${issues.slice(0, 5).map(i => `• <b>${i.type}</b>: ${i.message}`).join('\n')}
${issues.length > 5 ? `\n... and ${issues.length - 5} more` : ''}

Run <code>GET /api/admin/reconcile?autoFix=true</code> to auto-fix.`;

  await sendAlert(message, ctx);
}

/**
 * Alert when deployment fails
 */
export async function alertOnDeployFailure(
  deploymentId: string,
  error: string,
  ctx: AlertContext
): Promise<void> {
  const message = `❌ <b>Deployment Failed</b>

Deployment: <code>${deploymentId}</code>
Error: ${error}

Check logs for details.`;

  await sendAlert(message, ctx);
}

/**
 * Alert when webhook fails repeatedly
 */
export async function alertOnWebhookFailure(
  eventId: string,
  eventName: string,
  retries: number,
  error: string,
  ctx: AlertContext
): Promise<void> {
  const message = `⚠️ <b>Webhook Delivery Failed</b>

Event: ${eventName}
ID: <code>${eventId}</code>
Retries: ${retries}
Error: ${error}

Manual intervention may be required.`;

  await sendAlert(message, ctx);
}
