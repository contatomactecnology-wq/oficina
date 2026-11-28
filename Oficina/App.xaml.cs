namespace Oficina
{
    public partial class App : Application
    {
        public App()
        {
            InitializeComponent();
        }

        protected override Window CreateWindow(IActivationState? activationState)
        {
            // Linha Android: UI = oficina-web local (Views/WebOficinaPage).
            return new Window(new Views.WebOficinaPage());
        }
    }
}