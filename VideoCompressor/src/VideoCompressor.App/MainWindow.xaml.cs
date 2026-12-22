using System.ComponentModel;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace VideoCompressor.App;

public partial class MainWindow : Window
{
    private readonly MainWindowViewModel _viewModel;
    private bool _closingAfterCancellation;

    public MainWindow(MainWindowViewModel viewModel)
    {
        InitializeComponent();
        _viewModel = viewModel;
        DataContext = viewModel;
        if (viewModel.WindowLeft is { } left && viewModel.WindowTop is { } top)
        {
            Left = left;
            Top = top;
        }
    }

    private void Window_DragOver(object sender, DragEventArgs e)
    {
        e.Effects = e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
        e.Handled = true;
    }

    private void Window_Drop(object sender, DragEventArgs e)
    {
        if (e.Data.GetData(DataFormats.FileDrop) is string[] paths)
        {
            _viewModel.AddDroppedPaths(paths);
        }
    }

    private async void Window_Closing(object? sender, CancelEventArgs e)
    {
        if (_viewModel.IsRunning && !_closingAfterCancellation)
        {
            var answer = MessageBox.Show(
                this,
                "Compression is still running. Cancel the active job and exit?",
                "Compression in progress",
                MessageBoxButton.YesNo,
                MessageBoxImage.Warning,
                MessageBoxResult.No);
            if (answer != MessageBoxResult.Yes)
            {
                e.Cancel = true;
                return;
            }

            e.Cancel = true;
            IsEnabled = false;
            await _viewModel.CancelAndWaitForShutdownAsync();
            await _viewModel.SaveWindowSettingsAsync(ActualWidth, ActualHeight, Left, Top);
            _closingAfterCancellation = true;
            Close();
            return;
        }

        await _viewModel.SaveWindowSettingsAsync(ActualWidth, ActualHeight, Left, Top);
    }

    private void QueueGrid_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        _viewModel.SetSelectedJobs(QueueGrid.SelectedItems.OfType<JobViewModel>());
    }

    private void QueueGrid_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Delete || !_viewModel.RemoveSelectedCommand.CanExecute(null))
        {
            return;
        }

        _viewModel.RemoveSelectedCommand.Execute(null);
        e.Handled = true;
    }
}
