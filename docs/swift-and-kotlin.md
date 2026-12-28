# SwiftUI and Kotlin

The Convex side is the same for every app, so do the [setup](../README.md#setup)
first. Your app then needs two packages, the RevenueCat SDK and Convex's client
for [Swift](https://docs.convex.dev/client/swift) or
[Android](https://docs.convex.dev/client/android).

There are only two things to remember. Give RevenueCat the same user ID that
Convex uses, and call `refreshPurchases` after a login, a purchase or a restore.
If someone buys first and logs in after, RevenueCat doesn't send a webhook, so
that refresh is how Convex finds out.

## SwiftUI

```swift
import ConvexMobile
import RevenueCat

func signIn(userId: String) async throws {
  _ = try await Purchases.shared.logIn(userId)
  try await convex.mutation("purchases:refreshPurchases")
}

func buy(_ package: Package) async throws {
  let result = try await Purchases.shared.purchase(package: package)
  if result.userCancelled { return }
  try await convex.mutation("purchases:refreshPurchases")
}
```

Then read access like any other query.

```swift
.task {
  let updates = convex.subscribe(to: "purchases:isPremium", yielding: Bool.self)
    .replaceError(with: false).values
  for await premium in updates { isPremium = premium }
}
```

## Kotlin

```kotlin
import com.revenuecat.purchases.*

suspend fun signIn(userId: String) {
    Purchases.sharedInstance.awaitLogIn(userId)
    convex.mutation("purchases:refreshPurchases")
}

suspend fun buy(activity: Activity, item: Package) {
    Purchases.sharedInstance.awaitPurchase(PurchaseParams.Builder(activity, item).build())
    convex.mutation("purchases:refreshPurchases")
}
```

`awaitPurchase` throws when someone cancels. Then read access like any other
query.

```kotlin
val isPremium by remember { convex.subscribe<Boolean>("purchases:isPremium") }
    .collectAsState(null)
```

`convex` is your `ConvexClientWithAuth`. Log in to Convex first, because the
mutation reads the user from `ctx.auth`.
