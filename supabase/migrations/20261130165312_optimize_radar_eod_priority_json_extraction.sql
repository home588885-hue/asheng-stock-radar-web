CREATE OR REPLACE VIEW public.spring_swallow_eod_priority_refresh AS
 WITH held AS (
         SELECT spring_swallow_holdings.stock_id
           FROM spring_swallow_holdings
          WHERE spring_swallow_holdings.active = true
        UNION
         SELECT radar_member_holdings.stock_id
           FROM radar_member_holdings
          WHERE radar_member_holdings.active = true
        ), watched AS (
         SELECT DISTINCT spring_swallow_pullback_watch.stock_id
           FROM spring_swallow_pullback_watch
          WHERE spring_swallow_pullback_watch.active = true
        ), base AS MATERIALIZED (
         SELECT r.stock_id,
            r.stock_name,
            r.industry,
            r.market,
            r.as_of,
            r.stage,
            r.score,
            r.scores,
            r.metrics,
                        r.cautions,
            r.scanned_at,
            j.bottom_start,
            j.trade_lifecycle,
                CASE
                    WHEN h.stock_id IS NOT NULL THEN 1
                    ELSE 0
                END AS is_held,
                CASE
                    WHEN COALESCE((j.bottom_start ->> 'confirmed'::text)::boolean, false) OR COALESCE((j.ma_cluster ->> 'breakout_first_bar'::text)::boolean, false) OR COALESCE((j.ma_cluster ->> 'breakout_detected_raw'::text)::boolean, false) OR COALESCE((j.launch_sequence ->> 'second_buy_candidate'::text)::boolean, false) OR COALESCE(((j.ma_cluster -> 'launch_sequence'::text) ->> 'second_buy_candidate'::text)::boolean, false) OR COALESCE((j.v5 ->> 'entry_confirmed'::text)::boolean, false) OR COALESCE((j.v5 ->> 'pending_ready'::text)::boolean, false) OR (((j.trade_lifecycle -> 'entry'::text) ->> 'state'::text) = ANY (ARRAY['formal_candidate'::text, 'starter'::text, 'near'::text])) OR w.stock_id IS NOT NULL THEN 1
                    ELSE 0
                END AS is_entry,
                CASE
                    WHEN COALESCE((j.bottom_start ->> 'current_base'::text)::boolean, false) OR COALESCE((j.launch_candidate ->> 'eligible'::text)::boolean, false) OR COALESCE((j.ma_cluster ->> 'watch_ready'::text)::boolean, false) OR COALESCE((j.ma_cluster ->> 'all_rising'::text)::boolean, false) AND COALESCE((j.ma_cluster ->> 'above_all_mas'::text)::boolean, false) AND NULLIF(j.ma_cluster ->> 'distance_to_breakout_pct'::text, ''::text)::numeric >= '-5'::integer::numeric AND NULLIF(j.ma_cluster ->> 'distance_to_breakout_pct'::text, ''::text)::numeric <= 0::numeric AND NULLIF(j.daily_k, ''::text)::numeric >= 35::numeric AND NULLIF(j.daily_k, ''::text)::numeric <= 80::numeric AND NULLIF(j.position_1y_pct, ''::text)::numeric <= 80::numeric AND NULLIF(j.ma20, ''::text)::numeric > 0::numeric AND ((NULLIF(j.close, ''::text)::numeric / NULLIF(j.ma20, ''::text)::numeric - 1::numeric) * 100::numeric) <= 10::numeric AND NULLIF(j.current_volume_lots, ''::text)::numeric >= 1000::numeric AND NULLIF(j.avg_volume_20_lots, ''::text)::numeric >= 500::numeric AND NULLIF(j.ma_cluster ->> 'day_volume_ratio'::text, ''::text)::numeric >= 0.6 AND NULLIF(j.ma_cluster ->> 'day_volume_ratio'::text, ''::text)::numeric <= 1.8 THEN 1
                    ELSE 0
                END AS is_prelaunch
           FROM spring_swallow_scan_results r
 LEFT JOIN LATERAL jsonb_to_record(r.metrics) AS j(bottom_start jsonb, ma_cluster jsonb, launch_sequence jsonb, v5 jsonb, trade_lifecycle jsonb, launch_candidate jsonb, daily_k text, position_1y_pct text, ma20 text, close text, current_volume_lots text, avg_volume_20_lots text) ON true
             LEFT JOIN held h ON h.stock_id = r.stock_id
             LEFT JOIN watched w ON w.stock_id = r.stock_id
        )
 SELECT stock_id,
    stock_name,
    industry,
    market,
    stage,
    score,
    scores,
    metrics,
    cautions,
    scanned_at,
    as_of,
    is_held,
        CASE
            WHEN is_entry = 1 OR is_prelaunch = 1 OR (stage = ANY (ARRAY['B'::text, 'C'::text])) AND score >= 60 OR stage = 'A'::text AND score >= 86 THEN 1
            ELSE 0
        END AS is_candidate,
        CASE
            WHEN is_held = 1 THEN 1000
            ELSE 0
        END +
        CASE
            WHEN is_entry = 1 THEN 500
            ELSE 0
        END +
        CASE
            WHEN is_prelaunch = 1 THEN 420
            ELSE 0
        END +
        CASE
            WHEN COALESCE((bottom_start ->> 'confirmed'::text)::boolean, false) THEN 180
            ELSE 0
        END +
        CASE (trade_lifecycle -> 'entry'::text) ->> 'state'::text
            WHEN 'formal_candidate'::text THEN 160
            WHEN 'starter'::text THEN 140
            WHEN 'near'::text THEN 100
            ELSE 0
        END +
        CASE
            WHEN stage = 'C'::text THEN 100
            WHEN stage = 'B'::text THEN 80
            WHEN stage = 'A'::text AND score >= 86 THEN 60
            ELSE 0
        END + LEAST(COALESCE(score, 0), 99) AS priority_rank,
    is_entry,
    is_prelaunch
   FROM base;
