package io.nekohasekai.sagernet.ui.profile

import android.os.Bundle
import androidx.preference.EditTextPreference
import androidx.preference.PreferenceFragmentCompat
import io.nekohasekai.sagernet.Key
import io.nekohasekai.sagernet.R
import io.nekohasekai.sagernet.database.DataStore
import io.nekohasekai.sagernet.database.preference.EditTextPreferenceModifiers
import io.nekohasekai.sagernet.fmt.latent.LatentBean

class LatentSettingsActivity : ProfileSettingsActivity<LatentBean>() {
    override fun createEntity() = LatentBean()

    override fun LatentBean.init() {
        DataStore.profileName = name
        DataStore.serverAddress = serverAddress
        DataStore.serverPort = serverPort
        DataStore.serverUsername = uuid            // UUID stored in username field
        DataStore.serverPassword = sni             // SNI stored in password field
        DataStore.profileCacheStore.putString("apiPath", path)
        DataStore.profileCacheStore.putString("apiKey", apiKey)
        DataStore.profileCacheStore.putString("organization", organization)
        DataStore.profileCacheStore.putString("fp", utlsFingerprint)
    }

    override fun LatentBean.serialize() {
        name = DataStore.profileName
        serverAddress = DataStore.serverAddress
        serverPort = DataStore.serverPort
        uuid = DataStore.serverUsername
        sni = DataStore.serverPassword

        path = DataStore.profileCacheStore.getString("apiPath") ?: LatentBean.DEFAULT_PATH
        apiPath = path
        apiKey = DataStore.profileCacheStore.getString("apiKey") ?: ""
        organization = DataStore.profileCacheStore.getString("organization") ?: ""
        utlsFingerprint = DataStore.profileCacheStore.getString("fp") ?: "chrome"

        // Pin the API-call appearance.
        type = "http"
        security = "tls"
        host = sni
        alpn = "h2,http/1.1"
        // Allow self-signed certs for lab fixtures. Set false once a real CA
        // certificate + matching SNI is configured on the server.
        allowInsecure = true
    }

    override fun PreferenceFragmentCompat.createPreferences(
        savedInstanceState: Bundle?,
        rootKey: String?,
    ) {
        addPreferencesFromResource(R.xml.latent_preferences)
        findPreference<EditTextPreference>(Key.SERVER_PORT)!!.apply {
            setOnBindEditTextListener(EditTextPreferenceModifiers.Port)
        }
    }
}
