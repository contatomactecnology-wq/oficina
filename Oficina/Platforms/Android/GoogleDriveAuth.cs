using Android.App;
using Android.Content;
using Android.Gms.Auth.Api.Identity;
using Android.Gms.Common.Apis;
using Android.Gms.Tasks;

namespace Oficina.Platforms.Android;

/// <summary>
/// Token do Google Drive no Android.
///
/// O Google recusa login OAuth dentro de WebView, entao a web nao consegue
/// logar sozinha aqui. O token vem do Play Services (AuthorizationClient) e
/// a web recebe pela ponte (oficinaBridge.googleToken). Depois do primeiro
/// consentimento, os pedidos seguintes voltam sem tela nenhuma.
/// </summary>
public static class GoogleDriveAuth
{
    public const int AuthRequestCode = 4372;
    private const string Escopo = "https://www.googleapis.com/auth/drive.file";

    private static Action<string?, string?>? _pendente;

    /// <summary>concluir(token, erro). erro "precisa_login" = falta o consentimento.</summary>
    public static void ObterToken(Activity activity, bool interativo, Action<string?, string?> concluir)
    {
        try
        {
            var pedido = AuthorizationRequest.InvokeBuilder()
                .SetRequestedScopes(new List<Scope> { new Scope(Escopo) })
                .Build();
            Identity.GetAuthorizationClient(activity).Authorize(pedido)
                .AddOnSuccessListener(new AoTerSucesso(obj =>
                {
                    var res = obj as AuthorizationResult;
                    if (res == null) { concluir(null, "sem_resultado"); return; }
                    if (res.HasResolution)
                    {
                        if (!interativo || res.PendingIntent == null) { concluir(null, "precisa_login"); return; }
                        _pendente?.Invoke(null, "substituido");
                        _pendente = concluir;
                        try
                        {
                            activity.StartIntentSenderForResult(res.PendingIntent.IntentSender, AuthRequestCode, null, 0, 0, 0);
                        }
                        catch (Exception e)
                        {
                            _pendente = null;
                            concluir(null, e.Message);
                        }
                        return;
                    }
                    concluir(res.AccessToken, res.AccessToken == null ? "sem_token" : null);
                }))
                .AddOnFailureListener(new AoFalhar(e => concluir(null, e.Message ?? "falha")));
        }
        catch (Exception e)
        {
            concluir(null, e.Message);
        }
    }

    /// <summary>Volta da tela de consentimento (MainActivity.OnActivityResult).</summary>
    public static void EntregarResultado(Activity activity, Result resultCode, Intent? data)
    {
        var concluir = _pendente;
        _pendente = null;
        if (concluir == null) return;
        if (resultCode != Result.Ok) { concluir(null, "cancelado"); return; }
        try
        {
            var res = Identity.GetAuthorizationClient(activity).GetAuthorizationResultFromIntent(data);
            concluir(res.AccessToken, res.AccessToken == null ? "sem_token" : null);
        }
        catch (Exception e)
        {
            concluir(null, e.Message);
        }
    }

    /// <summary>Token recusado pelo Drive (401): tira do cache do Play Services.</summary>
    public static void LimparToken(Context ctx, string? token)
    {
        if (string.IsNullOrWhiteSpace(token)) return;
        try
        {
            var pedido = ClearTokenRequest.InvokeBuilder().SetToken(token).Build();
            Identity.GetAuthorizationClient(ctx).ClearToken(pedido);
        }
        catch { }
    }

    private sealed class AoTerSucesso : Java.Lang.Object, IOnSuccessListener
    {
        private readonly Action<Java.Lang.Object?> _acao;
        public AoTerSucesso(Action<Java.Lang.Object?> acao) => _acao = acao;
        public void OnSuccess(Java.Lang.Object? result) => _acao(result);
    }

    private sealed class AoFalhar : Java.Lang.Object, IOnFailureListener
    {
        private readonly Action<Java.Lang.Exception> _acao;
        public AoFalhar(Action<Java.Lang.Exception> acao) => _acao = acao;
        public void OnFailure(Java.Lang.Exception e) => _acao(e);
    }
}
