package dev.tavix.vixi

import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.getcapacitor.JSObject

/**
 * Google Play Billing for the Vixi plans (vixi/CONTRACT.md "In-app purchases"). The server
 * checks every purchase token with the Play Developer API and acknowledges it; the device only
 * starts purchases and reports the tokens.
 */
class PlayBilling(private val context: Context, private val onUnsolicited: () -> Unit) : PurchasesUpdatedListener {
    sealed interface Outcome {
        data class Purchased(val purchase: JSObject) : Outcome
        data object Pending : Outcome
        data object Cancelled : Outcome
        data class Failed(val message: String) : Outcome
    }

    private val client: BillingClient = BillingClient.newBuilder(context)
        .setListener(this)
        .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
        .enableAutoServiceReconnection()
        .build()
    private val details = mutableMapOf<String, ProductDetails>()
    private var purchaseCallback: ((Outcome) -> Unit)? = null

    /** Play Billing needs the Play Store app. */
    val available: Boolean
        get() = try {
            context.packageManager.getPackageInfo("com.android.vending", 0)
            true
        } catch (_: PackageManager.NameNotFoundException) {
            false
        }

    private fun connected(fail: (String) -> Unit, body: () -> Unit) {
        if (client.isReady) return body()
        client.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                if (result.responseCode == BillingClient.BillingResponseCode.OK) body() else fail(message(result))
            }

            override fun onBillingServiceDisconnected() = Unit
        })
    }

    fun products(ids: List<String>, done: (Result<List<JSObject>>) -> Unit) {
        if (ids.isEmpty()) return done(Result.success(emptyList()))
        connected({ done(Result.failure(IllegalStateException(it))) }) {
            val params = QueryProductDetailsParams.newBuilder()
                .setProductList(ids.map { QueryProductDetailsParams.Product.newBuilder().setProductId(it).setProductType(BillingClient.ProductType.SUBS).build() })
                .build()
            client.queryProductDetailsAsync(params) { result, found ->
                if (result.responseCode != BillingClient.BillingResponseCode.OK) {
                    done(Result.failure(IllegalStateException(message(result))))
                    return@queryProductDetailsAsync
                }
                val out = found.productDetailsList.mapNotNull { product ->
                    details[product.productId] = product
                    val offer = offerFor(product) ?: return@mapNotNull null
                    // The recurring price, after any free trial.
                    val price = offer.pricingPhases.pricingPhaseList.lastOrNull()?.formattedPrice ?: return@mapNotNull null
                    JSObject().put("id", product.productId).put("title", product.name).put("price", price)
                }
                done(Result.success(out))
            }
        }
    }

    /** The free-trial offer when the owner is eligible for one (Play only returns eligible offers), else the base plan. */
    private fun offerFor(product: ProductDetails): ProductDetails.SubscriptionOfferDetails? {
        val offers = product.subscriptionOfferDetails ?: return null
        return offers.firstOrNull { offer -> offer.pricingPhases.pricingPhaseList.any { it.priceAmountMicros == 0L } }
            ?: offers.firstOrNull { it.offerId == null }
            ?: offers.firstOrNull()
    }

    fun purchase(activity: Activity, productId: String, accountToken: String, done: (Outcome) -> Unit) {
        connected({ done(Outcome.Failed(it)) }) {
            val product = details[productId]
            val offer = product?.let(::offerFor)
            if (product == null || offer == null) return@connected done(Outcome.Failed("This plan is not available in Google Play right now."))
            val params = BillingFlowParams.newBuilder()
                .setProductDetailsParamsList(
                    listOf(BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(product).setOfferToken(offer.offerToken).build()),
                )
                // Links the purchase to this Vixi account on the server.
                .setObfuscatedAccountId(accountToken)
                .build()
            purchaseCallback = done
            activity.runOnUiThread {
                val result = client.launchBillingFlow(activity, params)
                if (result.responseCode != BillingClient.BillingResponseCode.OK) {
                    purchaseCallback = null
                    done(if (result.responseCode == BillingClient.BillingResponseCode.USER_CANCELED) Outcome.Cancelled else Outcome.Failed(message(result)))
                }
            }
        }
    }

    override fun onPurchasesUpdated(result: BillingResult, purchases: MutableList<Purchase>?) {
        val callback = purchaseCallback
        purchaseCallback = null
        if (callback == null) {
            // A pending purchase completed, or one made elsewhere: let the page sync.
            if (result.responseCode == BillingClient.BillingResponseCode.OK) onUnsolicited()
            return
        }
        when (result.responseCode) {
            BillingClient.BillingResponseCode.OK -> {
                val purchase = purchases?.firstOrNull()
                callback(
                    when (purchase?.purchaseState) {
                        Purchase.PurchaseState.PURCHASED -> Outcome.Purchased(json(purchase))
                        else -> Outcome.Pending
                    },
                )
            }
            BillingClient.BillingResponseCode.USER_CANCELED -> callback(Outcome.Cancelled)
            BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> callback(Outcome.Failed("You already have this plan. Use Restore purchases."))
            else -> callback(Outcome.Failed(message(result)))
        }
    }

    /** Subscriptions on this Play account. `unacknowledgedOnly`: the ones the server has not taken yet. */
    fun purchases(unacknowledgedOnly: Boolean, done: (Result<List<JSObject>>) -> Unit) {
        connected({ done(Result.failure(IllegalStateException(it))) }) {
            val params = QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build()
            client.queryPurchasesAsync(params) { result, list ->
                if (result.responseCode != BillingClient.BillingResponseCode.OK) {
                    done(Result.failure(IllegalStateException(message(result))))
                    return@queryPurchasesAsync
                }
                done(
                    Result.success(
                        list.filter { it.purchaseState == Purchase.PurchaseState.PURCHASED && (!unacknowledgedOnly || !it.isAcknowledged) }
                            .map(::json),
                    ),
                )
            }
        }
    }

    private fun json(p: Purchase) = JSObject()
        .put("store", "google")
        .put("id", p.purchaseToken)
        .put("productId", p.products.firstOrNull() ?: "")
        .put("purchaseToken", p.purchaseToken)

    private fun message(result: BillingResult) =
        result.debugMessage.ifEmpty { "Google Play could not complete this (code ${result.responseCode})." }
}
