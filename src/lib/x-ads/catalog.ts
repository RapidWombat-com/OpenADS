const groups: [string, string[]][] = [
  ['Accounts & Reads', [
    'list_ads_accounts', 'get_account_access', 'list_promotable_users',
    'get_ad_credit_balance', 'list_campaigns', 'get_campaign',
    'list_line_items', 'get_line_item', 'list_line_item_placements',
    'list_funding_instruments', 'get_funding_instrument', 'list_promoted_posts',
    'get_promoted_post', 'list_account_posts', 'get_active_entities',
  ]],
  ['Campaign Management', [
    'create_campaign', 'update_campaign', 'activate_campaign',
    'create_line_item', 'update_line_item', 'activate_line_item',
    'add_targeting_criterion', 'batch_targeting_criteria', 'remove_targeting',
    'create_ad_post', 'promote_post', 'delete_promoted_post',
    'delete_ads_object',
  ]],
  ['Analytics', [
    'get_account_stats', 'get_campaign_reach',
  ]],
  ['Targeting & Sizing', [
    'search_targeting_interests', 'search_targeting_locations', 'search_targeting_options',
    'list_targeting_criteria', 'get_targeting_criterion', 'estimate_audience',
  ]],
  ['Audiences', [
    'list_custom_audiences', 'get_custom_audience', 'create_custom_audience',
    'update_custom_audience', 'delete_custom_audience', 'list_custom_audience_targeted',
    'list_do_not_reach_lists', 'create_do_not_reach_list', 'delete_do_not_reach_list',
    'batch_do_not_reach_list_users',
  ]],
  ['Creatives & Media', [
    'list_cards', 'get_card', 'create_card',
    'delete_card', 'list_media_library', 'get_media_library_item',
    'create_media_library_item', 'update_media_library_item', 'delete_media_library_item',
    'list_account_media', 'get_account_media', 'delete_account_media',
    'list_media_creatives', 'get_media_creative', 'create_media_creative',
    'delete_media_creative', 'list_post_previews',
  ]],
  ['Media Upload', [
    'upload_ad_image', 'initialize_ad_video_upload', 'append_media_upload',
    'finalize_media_upload', 'get_media_upload_status', 'open_media_upload_box',
  ]],
  ['Conversion Tracking (Web)', [
    'get_pixel', 'create_pixel', 'check_pixel_events',
    'list_web_event_tags', 'create_web_event_tag', 'update_web_event_tag',
    'delete_web_event_tag',
  ]],
  ['Lead Generation', [
    'list_lead_forms', 'get_lead_form', 'create_lead_form',
    'update_lead_form', 'delete_lead_form', 'create_leads_export',
    'get_leads_export', 'download_leads_export', 'cancel_leads_export',
  ]],
  ['App Events, Tracking & Lists', [
    'list_app_event_tags', 'get_app_event_tag', 'create_app_event_tag',
    'delete_app_event_tag', 'list_tracking_tags', 'get_tracking_tag',
    'create_tracking_tag', 'update_tracking_tag', 'delete_tracking_tag',
    'list_app_lists', 'get_app_list', 'create_app_list',
    'delete_app_list',
  ]],
  ['Review & Feedback', [
    'get_promoted_post_appeal_eligibility', 'appeal_promoted_post', 'submit_mcp_feedback',
  ]],
];

export const catalog = new Map(groups.flatMap(([group, names]) => names.map(name => [name, group] as const)));

const restricted = new Set([
  'activate_campaign', 'activate_line_item', 'promote_post', 'create_ad_post', 'create_media_creative',
  'add_targeting_criterion', 'remove_targeting', 'batch_targeting_criteria', 'delete_ads_object',
  'appeal_promoted_post', 'open_media_upload_box', 'update_custom_audience', 'batch_do_not_reach_list_users',
  'delete_do_not_reach_list', 'delete_custom_audience',
]);

export function policy(name: string) {
  if (!catalog.has(name) || restricted.has(name)) return 'blocked';
  if (name === 'update_campaign' || name === 'update_line_item') return 'pause';
  if (name === 'create_campaign' || name === 'create_line_item') return 'draft';
  return /^(get|list|search|estimate|check|download)_/.test(name) ? 'read' : 'write';
}
