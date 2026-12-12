<?php
/**
 * Plugin Name:       Author Affiliate for WooCommerce
 * Description:       Credits WooCommerce sales to Author Affiliate partners, reverses refunded commissions and sends your customers to the recruiter.
 * Version:           1.0.0
 * Requires at least: 6.2
 * Requires PHP:      7.4
 * Requires Plugins:  woocommerce
 * WC requires at least: 8.0
 * Author:            Author Affiliate
 * Plugin URI:        https://github.com/NickThacker/authoraffiliate
 * License:           AGPL-3.0-or-later
 * Text Domain:       author-affiliate
 *
 * Talks to the Author Affiliate API:
 *   POST /api/v1/conversions  a paid order          (idempotent on paymentId = wc_order_<id>)
 *   POST /api/v1/refunds      a refund on that order (refundedTotal is the running total)
 *   POST /api/v1/customers    customers for the recruiter, up to 500 per call
 *   GET  /api/v1/programs     Test connection, and the program slug for op.js
 * Every call runs in the background through Action Scheduler (bundled with WooCommerce) and is retried.
 */

defined( 'ABSPATH' ) || exit;

final class Author_Affiliate_WC {
	const OPT          = 'aa_wc_settings';
	const META_CLICK   = '_aa_click';
	const META_REF     = '_aa_ref';
	const META_SENT    = '_aa_sent';
	const GROUP        = 'author-affiliate';
	const MAX_ATTEMPTS = 6;

	public static function init() {
		add_action( 'before_woocommerce_init', array( __CLASS__, 'declare_compat' ) );
		add_action( 'admin_menu', array( __CLASS__, 'menu' ) );
		add_action( 'admin_post_aa_wc_save', array( __CLASS__, 'save_settings' ) );
		add_action( 'admin_post_aa_wc_test', array( __CLASS__, 'test_connection' ) );
		add_action( 'admin_post_aa_wc_sync', array( __CLASS__, 'start_sync' ) );
		add_filter( 'plugin_action_links_' . plugin_basename( __FILE__ ), array( __CLASS__, 'settings_link' ) );

		add_action( 'wp_head', array( __CLASS__, 'print_script' ), 1 );

		// Remember the partner on the order: classic checkout and the block checkout.
		add_action( 'woocommerce_checkout_order_created', array( __CLASS__, 'capture_referral' ) );
		add_action( 'woocommerce_store_api_checkout_order_processed', array( __CLASS__, 'capture_referral' ) );

		// A paid order: payment gateways call payment_complete, offline methods move the status by hand.
		add_action( 'woocommerce_payment_complete', array( __CLASS__, 'queue_conversion' ) );
		add_action( 'woocommerce_order_status_processing', array( __CLASS__, 'queue_conversion' ) );
		add_action( 'woocommerce_order_status_completed', array( __CLASS__, 'queue_conversion' ) );
		add_action( 'woocommerce_order_refunded', array( __CLASS__, 'queue_refund' ), 10, 2 );

		add_action( 'aa_wc_send_conversion', array( __CLASS__, 'send_conversion' ), 10, 2 );
		add_action( 'aa_wc_send_refund', array( __CLASS__, 'send_refund' ), 10, 3 );
		add_action( 'aa_wc_sync_customers', array( __CLASS__, 'sync_customers' ), 10, 2 );
		add_action( 'aa_wc_sync_one', array( __CLASS__, 'sync_one' ), 10, 2 );
		add_action( 'init', array( __CLASS__, 'schedule_daily_sync' ) );
	}

	public static function declare_compat() {
		if ( class_exists( '\Automattic\WooCommerce\Utilities\FeaturesUtil' ) ) {
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'custom_order_tables', __FILE__, true );
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'cart_checkout_blocks', __FILE__, true );
		}
	}

	/* ---------------------------------------------------------------- settings */

	public static function settings() {
		$s = get_option( self::OPT, array() );
		return wp_parse_args(
			is_array( $s ) ? $s : array(),
			array(
				'app_url'    => 'https://authoraffiliate.com',
				'api_key'    => '',
				'program_id' => '',
				'slug'       => '',
				'script'     => '1',
			)
		);
	}

	private static function configured() {
		$s = self::settings();
		return '' !== $s['api_key'] && '' !== $s['program_id'];
	}

	public static function menu() {
		add_submenu_page( 'woocommerce', 'Author Affiliate', 'Author Affiliate', 'manage_woocommerce', 'author-affiliate', array( __CLASS__, 'page' ) );
	}

	public static function settings_link( $links ) {
		array_unshift( $links, '<a href="' . esc_url( admin_url( 'admin.php?page=author-affiliate' ) ) . '">Settings</a>' );
		return $links;
	}

	public static function page() {
		if ( ! current_user_can( 'manage_woocommerce' ) ) {
			return;
		}
		$s      = self::settings();
		$notice = isset( $_GET['aa_notice'] ) ? sanitize_text_field( wp_unslash( $_GET['aa_notice'] ) ) : '';
		$ok     = isset( $_GET['aa_ok'] ) && '1' === $_GET['aa_ok'];
		$last   = get_option( 'aa_wc_last_sync', '' );
		?>
		<div class="wrap">
			<h1>Author Affiliate</h1>
			<?php if ( $notice ) : ?>
				<div class="notice notice-<?php echo $ok ? 'success' : 'error'; ?> is-dismissible"><p><?php echo esc_html( $notice ); ?></p></div>
			<?php endif; ?>
			<p>Partner sales from this store are credited in Author Affiliate. Refunds reverse the commission. Your customers show up in the recruiter so you can invite them.</p>
			<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
				<?php wp_nonce_field( 'aa_wc_save' ); ?>
				<input type="hidden" name="action" value="aa_wc_save" />
				<table class="form-table" role="presentation">
					<tr>
						<th scope="row"><label for="aa_app_url">App URL</label></th>
						<td><input name="app_url" id="aa_app_url" type="url" class="regular-text" value="<?php echo esc_attr( $s['app_url'] ); ?>" /></td>
					</tr>
					<tr>
						<th scope="row"><label for="aa_api_key">API key</label></th>
						<td>
							<input name="api_key" id="aa_api_key" type="password" class="regular-text" autocomplete="off"
								placeholder="<?php echo $s['api_key'] ? 'Saved. Paste a new key to replace it.' : 'op_sk_…'; ?>" value="" />
							<p class="description">In Author Affiliate: Settings &gt; API &amp; webhooks. Give the key the <strong>Read</strong> and <strong>Record clicks, leads and conversions</strong> permissions.</p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="aa_program_id">Program ID</label></th>
						<td>
							<input name="program_id" id="aa_program_id" type="text" class="regular-text" value="<?php echo esc_attr( $s['program_id'] ); ?>" placeholder="prg_…" />
							<p class="description">The part after /app/ in the address bar when you open the program.</p>
						</td>
					</tr>
					<tr>
						<th scope="row">Tracking script</th>
						<td>
							<label><input name="script" type="checkbox" value="1" <?php checked( '1', $s['script'] ); ?> /> Add the Author Affiliate script to every page</label>
							<p class="description">Leave this on unless op.js is already in your theme.
								<?php echo $s['slug'] ? 'Program: <code>' . esc_html( $s['slug'] ) . '</code>' : 'Click Test connection to fill in the program.'; ?></p>
						</td>
					</tr>
				</table>
				<?php submit_button( 'Save settings' ); ?>
			</form>
			<hr />
			<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" style="display:inline-block;margin-right:8px">
				<?php wp_nonce_field( 'aa_wc_test' ); ?>
				<input type="hidden" name="action" value="aa_wc_test" />
				<?php submit_button( 'Test connection', 'secondary', 'submit', false ); ?>
			</form>
			<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" style="display:inline-block">
				<?php wp_nonce_field( 'aa_wc_sync' ); ?>
				<input type="hidden" name="action" value="aa_wc_sync" />
				<?php submit_button( 'Sync customers now', 'secondary', 'submit', false ); ?>
			</form>
			<p class="description"><?php echo $last ? 'Last customer sync: ' . esc_html( $last ) . '.' : 'Customers have not been synced yet.'; ?> They also sync once a day and after each paid order.</p>
		</div>
		<?php
	}

	private static function back( $message, $ok ) {
		wp_safe_redirect( add_query_arg( array( 'page' => 'author-affiliate', 'aa_notice' => rawurlencode( $message ), 'aa_ok' => $ok ? '1' : '0' ), admin_url( 'admin.php' ) ) );
		exit;
	}

	public static function save_settings() {
		if ( ! current_user_can( 'manage_woocommerce' ) || ! check_admin_referer( 'aa_wc_save' ) ) {
			wp_die( 'Not allowed' );
		}
		$s   = self::settings();
		$url = isset( $_POST['app_url'] ) ? esc_url_raw( trim( wp_unslash( $_POST['app_url'] ) ) ) : '';
		$s['app_url'] = $url ? untrailingslashit( $url ) : 'https://authoraffiliate.com';
		$key          = isset( $_POST['api_key'] ) ? sanitize_text_field( wp_unslash( $_POST['api_key'] ) ) : '';
		if ( '' !== $key ) {
			$s['api_key'] = $key;
		}
		$pid = isset( $_POST['program_id'] ) ? sanitize_text_field( wp_unslash( $_POST['program_id'] ) ) : '';
		if ( $pid !== $s['program_id'] ) {
			$s['slug'] = '';
		}
		$s['program_id'] = $pid;
		$s['script']     = isset( $_POST['script'] ) ? '1' : '0';
		update_option( self::OPT, $s, false );
		self::back( 'Settings saved. Click Test connection to check them.', true );
	}

	public static function test_connection() {
		if ( ! current_user_can( 'manage_woocommerce' ) || ! check_admin_referer( 'aa_wc_test' ) ) {
			wp_die( 'Not allowed' );
		}
		if ( ! self::configured() ) {
			self::back( 'Add the API key and program ID first.', false );
		}
		$r = self::api( 'GET', '/programs' );
		if ( is_wp_error( $r ) ) {
			self::back( 'Could not reach Author Affiliate: ' . $r->get_error_message(), false );
		}
		if ( 401 === $r['status'] ) {
			self::back( 'The API key was not accepted. Check that you pasted all of it.', false );
		}
		if ( 403 === $r['status'] ) {
			self::back( 'The API key needs the Read permission as well as Record clicks, leads and conversions.', false );
		}
		if ( 200 !== $r['status'] ) {
			self::back( 'Author Affiliate answered with an error (' . $r['status'] . ').', false );
		}
		$s     = self::settings();
		$found = null;
		foreach ( (array) ( $r['body']['data'] ?? array() ) as $p ) {
			if ( ( $p['id'] ?? '' ) === $s['program_id'] ) {
				$found = $p;
			}
		}
		if ( ! $found ) {
			self::back( 'The key works, but that program ID is not in its workspace.', false );
		}
		$s['slug'] = sanitize_title( $found['slug'] );
		update_option( self::OPT, $s, false );
		self::back( 'Connected to ' . $found['name'] . '.', true );
	}

	/* ---------------------------------------------------------------- tracking */

	public static function print_script() {
		$s = self::settings();
		if ( '1' !== $s['script'] || '' === $s['slug'] || is_admin() ) {
			return;
		}
		printf(
			'<script async src="%s" data-program="%s"></script>' . "\n",
			esc_url( $s['app_url'] . '/op.js' ),
			esc_attr( $s['slug'] )
		);
	}

	/** The op_ref cookie op.js sets: JSON {c: click id, v: visitor id, p: partner code}. */
	private static function referral_cookie() {
		if ( empty( $_COOKIE['op_ref'] ) ) {
			return null;
		}
		$v = json_decode( wp_unslash( $_COOKIE['op_ref'] ), true ); // PHP has already URL-decoded it.
		if ( ! is_array( $v ) ) {
			return null;
		}
		$clean = function ( $x ) {
			return is_string( $x ) && preg_match( '/^[A-Za-z0-9_\-]{1,64}$/', $x ) ? $x : '';
		};
		return array( 'click' => $clean( $v['c'] ?? '' ), 'ref' => $clean( $v['p'] ?? '' ) );
	}

	public static function capture_referral( $order ) {
		$order = $order instanceof WC_Order ? $order : wc_get_order( $order );
		$ref   = self::referral_cookie();
		if ( ! $order || ! $ref || ( '' === $ref['click'] && '' === $ref['ref'] ) ) {
			return;
		}
		if ( '' !== $ref['click'] ) {
			$order->update_meta_data( self::META_CLICK, $ref['click'] );
		}
		if ( '' !== $ref['ref'] ) {
			$order->update_meta_data( self::META_REF, $ref['ref'] );
		}
		$order->save();
	}

	/* ---------------------------------------------------------------- orders */

	/** Products after discounts, without tax, shipping or fees, in minor units. */
	private static function minor( $amount ) {
		return (int) round( (float) $amount * pow( 10, wc_get_price_decimals() ) );
	}

	private static function order_amount( WC_Order $order ) {
		$sum = 0.0;
		foreach ( $order->get_items( 'line_item' ) as $item ) {
			$sum += (float) $item->get_total();
		}
		return self::minor( $sum );
	}

	/** One id per buyer: the account id, or the email for guests. Matches the customer sync. */
	private static function customer_key( WC_Order $order ) {
		$uid = $order->get_customer_id();
		return $uid ? 'user_' . $uid : 'guest_' . strtolower( (string) $order->get_billing_email() );
	}

	private static function iso( $date ) {
		return $date ? gmdate( 'Y-m-d\TH:i:s.000\Z', $date->getTimestamp() ) : null;
	}

	public static function queue_conversion( $order_id ) {
		if ( ! self::configured() || ! function_exists( 'as_enqueue_async_action' ) ) {
			return;
		}
		$order = wc_get_order( $order_id );
		if ( ! $order || $order instanceof WC_Order_Refund || $order->get_meta( self::META_SENT ) || ! $order->is_paid() ) {
			return;
		}
		$args = array( (int) $order_id, 1 );
		if ( ! as_has_scheduled_action( 'aa_wc_send_conversion', $args, self::GROUP ) ) {
			as_enqueue_async_action( 'aa_wc_send_conversion', $args, self::GROUP );
		}
	}

	public static function send_conversion( $order_id, $attempt = 1 ) {
		$order = wc_get_order( $order_id );
		if ( ! $order || $order->get_meta( self::META_SENT ) ) {
			return;
		}
		$amount = self::order_amount( $order );
		$email  = sanitize_email( (string) $order->get_billing_email() );
		if ( $amount <= 0 ) {
			$order->update_meta_data( self::META_SENT, 'skipped: nothing paid for products' );
			$order->save();
			return;
		}
		$coupons = $order->get_coupon_codes();
		$body    = array(
			'programId'   => self::settings()['program_id'],
			'paymentId'   => 'wc_order_' . $order->get_id(),
			'customerId'  => self::customer_key( $order ),
			'amount'      => $amount,
			'currency'    => strtolower( $order->get_currency() ),
			'email'       => $email ? $email : null,
			'clickId'     => $order->get_meta( self::META_CLICK ) ? $order->get_meta( self::META_CLICK ) : null,
			'partnerCode' => $order->get_meta( self::META_REF ) ? $order->get_meta( self::META_REF ) : null,
			'promoCode'   => $coupons ? (string) reset( $coupons ) : null,
			'paidAt'      => self::iso( $order->get_date_paid() ? $order->get_date_paid() : $order->get_date_created() ),
		);
		$r = self::api( 'POST', '/conversions', array_filter( $body, function ( $v ) { return null !== $v; } ) );
		if ( self::done( $r ) ) {
			$order->update_meta_data( self::META_SENT, (string) $amount );
			$order->save();
			$order->add_order_note( 'Author Affiliate: sale recorded.' );
			self::queue_sync_one( $order );
			return;
		}
		self::retry( 'aa_wc_send_conversion', array( (int) $order_id ), $attempt, $r );
	}

	public static function queue_refund( $order_id, $refund_id ) {
		if ( ! self::configured() || ! function_exists( 'as_enqueue_async_action' ) ) {
			return;
		}
		as_enqueue_async_action( 'aa_wc_send_refund', array( (int) $order_id, (int) $refund_id, 1 ), self::GROUP );
	}

	public static function send_refund( $order_id, $refund_id, $attempt = 1 ) {
		$order = wc_get_order( $order_id );
		if ( ! $order ) {
			return;
		}
		$sent = (string) $order->get_meta( self::META_SENT );
		if ( '' === $sent ) {
			// The sale is still queued or retrying: try again later rather than lose the refund.
			self::retry( 'aa_wc_send_refund', array( (int) $order_id, (int) $refund_id ), $attempt, null );
			return;
		}
		$charged = (int) $sent;
		if ( $charged <= 0 ) {
			return; // the sale was skipped (nothing paid for products), so there is no commission to reverse
		}
		// Refunds count against the products share of the order, so tax and shipping refunds don't overshoot.
		$total    = (float) $order->get_total();
		$refunded = (float) $order->get_total_refunded();
		$share    = $total > 0 ? min( 1, $refunded / $total ) : 1;
		$r        = self::api(
			'POST',
			'/refunds',
			array(
				'programId'     => self::settings()['program_id'],
				'paymentId'     => 'wc_order_' . $order->get_id(),
				'refundId'      => 'wc_refund_' . $refund_id,
				'refundedTotal' => (int) min( $charged, round( $charged * $share ) ),
				'chargedTotal'  => $charged,
			)
		);
		if ( self::done( $r ) ) {
			$order->add_order_note( 'Author Affiliate: refund recorded.' );
			self::queue_sync_one( $order );
			return;
		}
		self::retry( 'aa_wc_send_refund', array( (int) $order_id, (int) $refund_id ), $attempt, $r );
	}

	/* ---------------------------------------------------------------- customers */

	public static function schedule_daily_sync() {
		if ( function_exists( 'as_has_scheduled_action' ) && self::configured()
			&& ! as_has_scheduled_action( 'aa_wc_sync_customers', array( 1, 1 ), self::GROUP ) ) {
			as_schedule_recurring_action( time() + HOUR_IN_SECONDS, DAY_IN_SECONDS, 'aa_wc_sync_customers', array( 1, 1 ), self::GROUP );
		}
	}

	public static function start_sync() {
		if ( ! current_user_can( 'manage_woocommerce' ) || ! check_admin_referer( 'aa_wc_sync' ) ) {
			wp_die( 'Not allowed' );
		}
		if ( ! self::configured() ) {
			self::back( 'Add the API key and program ID first.', false );
		}
		as_enqueue_async_action( 'aa_wc_sync_customers', array( 1, 0 ), self::GROUP );
		self::back( 'Customer sync started. It runs in the background and takes a minute or two.', true );
	}

	/** Buyers keyed like customer_key(), built from paid orders: lifetime spend, first purchase, name. */
	private static function collect( array $orders, array &$people ) {
		$decimals = pow( 10, wc_get_price_decimals() );
		foreach ( $orders as $order ) {
			if ( ! $order instanceof WC_Order ) {
				continue;
			}
			$email = strtolower( (string) $order->get_billing_email() );
			if ( '' === $email && ! $order->get_customer_id() ) {
				continue;
			}
			$k     = self::customer_key( $order );
			$gross = 0.0;
			foreach ( $order->get_items( 'line_item' ) as $item ) {
				$gross += (float) $item->get_total();
			}
			$total = (float) $order->get_total();
			$net   = $total > 0 ? $gross * max( 0, 1 - (float) $order->get_total_refunded() / $total ) : $gross;
			$when  = $order->get_date_paid() ? $order->get_date_paid() : $order->get_date_created();
			$name  = trim( $order->get_billing_first_name() . ' ' . $order->get_billing_last_name() );
			if ( ! isset( $people[ $k ] ) ) {
				$people[ $k ] = array(
					'id'            => $k,
					'email'         => is_email( $email ) ? $email : null,
					'name'          => '' !== $name ? $name : null,
					'lifetimeValue' => 0,
					'currency'      => strtolower( $order->get_currency() ),
					'since'         => $when ? $when->getTimestamp() : null,
				);
			}
			$people[ $k ]['lifetimeValue'] += (int) round( $net * $decimals );
			if ( $when && ( null === $people[ $k ]['since'] || $when->getTimestamp() < $people[ $k ]['since'] ) ) {
				$people[ $k ]['since'] = $when->getTimestamp();
			}
		}
	}

	private static function paid_orders( array $extra ) {
		return wc_get_orders(
			array_merge(
				array(
					'status' => array( 'wc-processing', 'wc-completed' ),
					'type'   => 'shop_order',
					'limit'  => 200,
				),
				$extra
			)
		);
	}

	/**
	 * The full sync walks paid orders 200 at a time, keeping the running totals in an option between pages,
	 * then sends everyone in batches of 500. $daily is 1 for the recurring run (its args must stay fixed).
	 */
	public static function sync_customers( $page = 1, $daily = 0 ) {
		if ( ! self::configured() ) {
			return;
		}
		$page   = max( 1, (int) $page );
		$people = 1 === $page ? array() : (array) get_option( 'aa_wc_sync_buffer', array() );
		$orders = self::paid_orders( array( 'paged' => $page, 'orderby' => 'ID', 'order' => 'ASC' ) );
		self::collect( $orders, $people );
		if ( count( $orders ) === 200 ) {
			update_option( 'aa_wc_sync_buffer', $people, false );
			as_enqueue_async_action( 'aa_wc_sync_customers', array( $page + 1, 0 ), self::GROUP );
			return;
		}
		delete_option( 'aa_wc_sync_buffer' );
		foreach ( array_chunk( array_values( $people ), 500 ) as $chunk ) {
			$r = self::post_customers( $chunk );
			if ( ! self::done( $r ) ) {
				self::log( 'Customer sync failed', $r );
				return;
			}
		}
		update_option( 'aa_wc_last_sync', wp_date( 'M j, Y g:i a' ), false );
	}

	private static function queue_sync_one( WC_Order $order ) {
		$key = self::customer_key( $order );
		if ( function_exists( 'as_enqueue_async_action' ) && ! as_has_scheduled_action( 'aa_wc_sync_one', array( $key, 1 ), self::GROUP ) ) {
			as_enqueue_async_action( 'aa_wc_sync_one', array( $key, 1 ), self::GROUP );
		}
	}

	/** Recount one buyer after a sale or refund. */
	public static function sync_one( $key, $attempt = 1 ) {
		$people = array();
		if ( 0 === strpos( $key, 'user_' ) ) {
			$orders = self::paid_orders( array( 'customer_id' => (int) substr( $key, 5 ), 'limit' => -1 ) );
		} else {
			$orders = self::paid_orders( array( 'billing_email' => substr( $key, 6 ), 'customer_id' => 0, 'limit' => -1 ) );
		}
		self::collect( $orders, $people );
		if ( ! $people ) {
			return;
		}
		$r = self::post_customers( array_values( $people ) );
		if ( ! self::done( $r ) ) {
			self::retry( 'aa_wc_sync_one', array( $key ), $attempt, $r );
		}
	}

	private static function post_customers( array $people ) {
		$list = array();
		foreach ( $people as $p ) {
			$list[] = array_filter(
				array(
					'id'            => $p['id'],
					'email'         => $p['email'],
					'name'          => $p['name'] ? mb_substr( $p['name'], 0, 200 ) : null,
					'lifetimeValue' => max( 0, (int) $p['lifetimeValue'] ),
					'currency'      => $p['currency'],
					'customerSince' => $p['since'] ? gmdate( 'Y-m-d\TH:i:s.000\Z', $p['since'] ) : null,
				),
				function ( $v ) { return null !== $v; }
			);
		}
		return self::api(
			'POST',
			'/customers',
			array( 'programId' => self::settings()['program_id'], 'source' => 'woocommerce', 'customers' => $list )
		);
	}

	/* ---------------------------------------------------------------- http */

	private static function api( $method, $path, $body = null ) {
		$s    = self::settings();
		$args = array(
			'method'  => $method,
			'timeout' => 20,
			'headers' => array(
				'Authorization' => 'Bearer ' . $s['api_key'],
				'Content-Type'  => 'application/json',
				'Accept'        => 'application/json',
				'User-Agent'    => 'AuthorAffiliate-WooCommerce/1.0',
			),
		);
		if ( null !== $body ) {
			$args['body'] = wp_json_encode( $body );
		}
		$r = wp_remote_request( $s['app_url'] . '/api/v1' . $path, $args );
		if ( is_wp_error( $r ) ) {
			return $r;
		}
		return array(
			'status' => (int) wp_remote_retrieve_response_code( $r ),
			'body'   => json_decode( wp_remote_retrieve_body( $r ), true ),
		);
	}

	private static function done( $r ) {
		return ! is_wp_error( $r ) && $r['status'] >= 200 && $r['status'] < 300;
	}

	/** Network errors, rate limits and server errors retry with backoff; a rejected request (4xx) is logged once. */
	private static function retry( $hook, array $args, $attempt, $r ) {
		$status    = is_array( $r ) ? $r['status'] : 0;
		$temporary = null === $r || is_wp_error( $r ) || 429 === $status || $status >= 500;
		if ( $temporary && $attempt < self::MAX_ATTEMPTS ) {
			$args[] = $attempt + 1;
			as_schedule_single_action( time() + 60 * pow( 4, $attempt - 1 ), $hook, $args, self::GROUP );
			return;
		}
		self::log( $hook . ' gave up after attempt ' . $attempt, $r );
	}

	private static function log( $message, $r ) {
		$detail = is_wp_error( $r ) ? $r->get_error_message() : ( is_array( $r ) ? $r['status'] . ' ' . wp_json_encode( $r['body'] ) : '' );
		if ( function_exists( 'wc_get_logger' ) ) {
			wc_get_logger()->error( $message . ': ' . $detail, array( 'source' => 'author-affiliate' ) );
		}
	}
}

Author_Affiliate_WC::init();
