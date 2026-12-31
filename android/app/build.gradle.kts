import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "gh.easthoodfarms.app"
    // CI requests API 37 when the official SDK is available; retain a stable API 36 fallback.
    val platformApi = (project.findProperty("androidApi") as String?)?.toIntOrNull() ?: 36
    compileSdk = platformApi

    defaultConfig {
        applicationId = "gh.easthoodfarms.app"
        minSdk = 26
        targetSdk = platformApi
        // CI passes a number that goes up with every build. Android only lets an update install over
        // the old app when this number is higher and the signing key is the same.
        val code = (project.findProperty("versionCode") as String?)?.toIntOrNull() ?: 1
        versionCode = code
        versionName = "1.0.$code"
        val baseUrl = (project.findProperty("apiBaseUrl") as String?)?.takeIf { it.isNotBlank() }
            ?: "https://CHANGE-ME.example.com/api/v1/"
        buildConfigField("String", "API_BASE_URL", "\"$baseUrl\"")
    }

    // One fixed signing key for every build, so each new APK installs over the old one.
    val signing = Properties().apply {
        val f = rootProject.file("signing.properties")
        if (f.exists()) f.inputStream().use { load(it) }
        System.getenv("EF_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }?.let { file ->
            // Trim so a trailing newline or space on the pasted secret does not read as a wrong password.
            val pass = (System.getenv("EF_KEYSTORE_PASSWORD") ?: "").trim()
            setProperty("storeFile", file)
            setProperty("storePassword", pass)
            setProperty("keyAlias", System.getenv("EF_KEY_ALIAS") ?: "easthoodfarms")
            setProperty("keyPassword", pass)
        }
    }
    signingConfigs {
        if (signing.isNotEmpty()) {
            create("ef") {
                storeFile = File(signing.getProperty("storeFile")).let { if (it.isAbsolute) it else rootProject.file(it.path) }
                storePassword = signing.getProperty("storePassword")
                keyAlias = signing.getProperty("keyAlias")
                keyPassword = signing.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        debug {
            signingConfigs.findByName("ef")?.let { signingConfig = it }
        }
        release {
            signingConfigs.findByName("ef")?.let { signingConfig = it }
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.core:core-ktx:1.15.0")
    // The fragment library must match the newer activity library, or FragmentActivity crashes on start.
    implementation("androidx.fragment:fragment:1.8.5")
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("androidx.exifinterface:exifinterface:1.3.7")
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.android.gms:play-services-location:21.3.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
